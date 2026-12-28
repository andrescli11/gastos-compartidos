begin;
-- ADR041: creator, organizers and participants of a space.
alter table app_private.space_members add column organizer boolean not null default false;

-- Null when the account has no valid membership.
create function app_private.space_role(p_space uuid,p_account uuid) returns text
language sql stable set search_path='' as $$
  select case when t.owner_account_id=p_account then 'creator' when m.organizer then 'organizer' else 'participant' end
  from app_private.space_members m join app_private.trip t on t.id=m.trip_id
  join app_private.access_links l on l.id=m.link_id left join app_private.participants p on p.id=l.participant_id
  where m.trip_id=p_space and m.account_id=p_account and l.revoked_at is null
    and (l.expires_at is null or l.expires_at>statement_timestamp()) and (l.role='admin' or p.active)
    and ((t.space_kind='shared' and not t.loose) or t.owner_account_id=p_account);
$$;

-- The creator acts for everybody without access in the space; an organizer only
-- for those they added. It still ends as soon as that person receives a login.
create function app_private.manages_guest(p_space uuid,p_account uuid,p_guest uuid) returns boolean
language sql stable set search_path='' as $$
  select exists(select 1 from app_private.space_members m join app_private.trip t on t.id=m.trip_id
    join app_private.accounts guest on guest.id=m.account_id
    where m.trip_id=p_space and m.account_id=p_guest and t.space_kind='shared'
      and guest.login_link_id is null and guest.created_by is not null
      and case app_private.space_role(p_space,p_account) when 'creator' then true
        when 'organizer' then guest.created_by=p_account else false end);
$$;
create or replace function app_private.manages_participant(p_actor app_private.access_links,p_participant uuid) returns boolean
language sql stable set search_path='' as $$
  select exists(
    select 1 from app_private.space_members mine
    join app_private.access_links l on l.trip_id=p_actor.trip_id and l.participant_id=p_participant
    join app_private.space_members theirs on theirs.link_id=l.id
    where mine.link_id=p_actor.id and mine.trip_id=p_actor.trip_id
      and app_private.manages_guest(mine.trip_id,mine.account_id,theirs.account_id)
  );
$$;
-- A settlement across spaces needs it in every space they share.
create function app_private.manages_everywhere(p_account uuid,p_guest uuid) returns boolean
language sql stable set search_path='' as $$
  select coalesce(bool_and(app_private.manages_guest(s.space_id,p_account,p_guest)),false)
  from app_private.cross_space_pair(p_account,p_guest) s;
$$;

-- Every member reads who is in the space; only who may add people sees the rest.
create or replace function app_api.space_people(p_hash text,p_space uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; actor text; private_ledger boolean;
begin
  account:=app_private.require_account(p_hash);
  actor:=app_private.space_role(p_space,account.id);
  select loose into private_ledger from app_private.trip where id=p_space and space_kind='shared';
  if actor is null or private_ledger is null then raise exception using errcode='42501',message='space_forbidden'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'name',a.display_name,
      'member',m.link_id is not null,'guest',a.login_link_id is null,
      'role',case when m.link_id is not null then coalesce(app_private.space_role(p_space,a.id),'participant') end)
      order by a.display_name,a.id),'[]'::jsonb)
    from app_private.accounts a left join app_private.space_members m on m.trip_id=p_space and m.account_id=a.id
    left join app_private.access_links l on l.id=m.link_id
    left join app_private.pin_credentials c on c.link_id=a.login_link_id
    -- The account that administers the app is not a participant.
    where l.role is distinct from 'admin' and (m.link_id is not null or (actor<>'participant'
      and ((c.enabled and not private_ledger) or (a.login_link_id is null and a.created_by=account.id)))));
end $$;

create function app_api.space_organizer(p_hash text,p_space uuid,p_person uuid,p_organizer boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts;
begin
  account:=app_private.require_account(p_hash);
  if p_person is null or p_organizer is null then raise exception using errcode='22023',message='invalid_organizer'; end if;
  perform 1 from app_private.trip where id=p_space and space_kind='shared' and not loose for update;
  if not found or app_private.space_role(p_space,account.id) is distinct from 'creator' or p_person=account.id
    then raise exception using errcode='42501',message='space_forbidden'; end if;
  -- Only somebody who can log in; removing the role is always possible.
  update app_private.space_members m set organizer=p_organizer
    from app_private.accounts a,app_private.access_links l
    where m.trip_id=p_space and m.account_id=p_person and a.id=m.account_id and l.id=m.link_id and l.role='participant'
      and (not p_organizer or (a.login_link_id is not null and app_private.space_role(p_space,p_person) is not null));
  if not found then raise exception using errcode='42501',message='person_forbidden'; end if;
  return jsonb_build_object('organizer',p_organizer);
end $$;

-- Every replacement must match the reviewed definition exactly once.
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('app_api.space_member_add(text,uuid,uuid,text)',
     'and space_kind=''shared'' and owner_account_id=account.id for update;
  if not found then',
     'and space_kind=''shared'' for update;
  if not found or coalesce(app_private.space_role(p_space,account.id),''participant'')=''participant'' then'),
    ('app_api.space_image_set(text,uuid,bytea)',
     'where id=p_space and owner_account_id=account.id for no key update;
  if not found then',
     'where id=p_space for no key update;
  if not found or coalesce(app_private.space_role(p_space,account.id),''participant'')=''participant'' then'),
    ('app_api.space_dashboard(text,date)','''pinned'',pinned_at is not null',
     '''pinned'',pinned_at is not null,''role'',app_private.space_role(id,account.id)'),
    ('app_api.space_dashboard(text,date)',
     'exists(select 1 from app_private.accounts g where g.id=account_id and g.login_link_id is null and g.created_by=account.id)',
     'app_private.manages_everywhere(account.id,account_id)'),
    ('app_api.cross_space_confirm(text,uuid,text,uuid,jsonb)',
     'managed:=exists(select 1 from app_private.accounts where id=p_other and login_link_id is null and created_by=account.id)
    and not exists(select 1 from app_private.trip where id=any(locked_spaces) and owner_account_id is distinct from account.id);',
     'managed:=app_private.manages_everywhere(account.id,p_other);'),
    -- Whoever already has a login keeps it: the link of a new membership in
    -- Adiós Yacolino must not be offered as somebody else without a PIN.
    ('app_api.list_pin_users(text)','and (l.role=''admin'' or p.active);',
     'and (l.role=''admin'' or p.active)
  and (c.link_id is not null or not exists(select 1 from app_private.space_members m join app_private.accounts a on a.id=m.account_id
    where m.link_id=l.id and a.login_link_id is not null and a.login_link_id<>l.id));')
  ) as patches(target,old_text,new_text)
  loop
    source:=pg_get_functiondef(item.target::regprocedure);
    if (length(source)-length(replace(source,item.old_text,'')))/length(item.old_text)<>1 then
      raise exception 'Unexpected definition of %: %',item.target,left(item.old_text,60);
    end if;
    execute replace(source,item.old_text,item.new_text);
  end loop;
end $patch$;

revoke all on function app_private.space_role(uuid,uuid),app_private.manages_guest(uuid,uuid,uuid),
  app_private.manages_everywhere(uuid,uuid),app_api.space_organizer(text,uuid,uuid,boolean) from public;
grant execute on function app_api.space_organizer(text,uuid,uuid,boolean) to cusco_bff;
commit;
