begin;

-- ADR038: one-off expenses with people who do not use the app. Each account has
-- at most one private ledger for them. It reuses the shared ledger, so balances
-- and receipts work the same, but only its owner can ever open it.
alter table app_private.trip add column loose boolean not null default false
  check (not loose or (space_kind='shared' and owner_account_id is not null));
create unique index loose_space_per_account on app_private.trip(owner_account_id) where loose;

-- Creates the ledger the first time and adds the names it does not have yet.
-- Within it a name identifies a person, so retries never duplicate anybody.
create function app_api.loose_people(p_hash text,p_names text[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; spot uuid; item text; person uuid; link uuid; found_ids uuid[]:='{}';
begin
  account:=app_private.require_account(p_hash);
  if p_names is null or cardinality(p_names)>30 or exists(select 1 from unnest(p_names) n(name)
    where name is null or length(btrim(name)) not between 1 and 100)
    then raise exception using errcode='22023',message='invalid_person'; end if;
  perform 1 from app_private.accounts where id=account.id for update;
  select id into spot from app_private.trip where owner_account_id=account.id and loose for update;
  if not found then
    insert into app_private.trip(name,space_kind,owner_account_id,loose)
      values('Gastos sueltos','shared',account.id,true) returning id into spot;
    update app_private.trip set configuration_chosen_by=app_private.add_space_member(spot,account.id),
      configuration_chosen_at=clock_timestamp() where id=spot;
  end if;
  foreach item in array p_names loop
    select p.id into person from app_private.participants p
      where p.trip_id=spot and lower(btrim(p.display_name))=lower(btrim(item)) order by p.id limit 1;
    if not found then
      if (select count(*) from app_private.participants where trip_id=spot)>=200
        then raise exception using errcode='22023',message='too_many_people'; end if;
      insert into app_private.accounts(display_name,created_by) values(btrim(item),account.id) returning id into person;
      link:=app_private.add_space_member(spot,person);
      select participant_id into person from app_private.access_links where id=link;
      update app_private.trip set ledger_version=ledger_version+1 where id=spot;
    end if;
    if not person=any(found_ids) then found_ids:=found_ids||person; end if;
  end loop;
  return jsonb_build_object('space',spot,'people',to_jsonb(found_ids));
end $$;
revoke all on function app_api.loose_people(text,text[]) from public;
grant execute on function app_api.loose_people(text,text[]) to cusco_bff;

-- Every replacement must match the reviewed definition exactly once.
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    -- A guest who later receives access must not read the owner's other expenses.
    ('app_private.require_session(text)',
     '(t.space_kind=''shared'' or t.owner_account_id=a.id)',
     '((t.space_kind=''shared'' and not t.loose) or t.owner_account_id=a.id)'),
    ('app_api.space_dashboard(text,date)',
     '(t.space_kind=''shared'' or t.owner_account_id=account.id)',
     '((t.space_kind=''shared'' and not t.loose) or t.owner_account_id=account.id)'),
    ('app_api.space_image(text,uuid)',
     '(t.space_kind=''shared'' or t.owner_account_id=account.id)',
     '((t.space_kind=''shared'' and not t.loose) or t.owner_account_id=account.id)'),
    ('app_api.space_dashboard(text,date)',
     '''kind'',space_kind,',
     '''kind'',space_kind,''loose'',(select t.loose from app_private.trip t where t.id=member.id),'),
    -- Only people without access belong here.
    ('app_api.space_people(text,uuid)',
     'or c.enabled or',
     'or (c.enabled and not exists(select 1 from app_private.trip t where t.id=p_space and t.loose)) or'),
    ('app_api.space_member_add(text,uuid,uuid,text)',
     'if not found or (person.login_link_id is null',
     'if not found or (person.login_link_id is not null and exists(select 1 from app_private.trip t where t.id=p_space and t.loose)) or (person.login_link_id is null')
  ) as patches(target,old_text,new_text)
  loop
    source:=pg_get_functiondef(item.target::regprocedure);
    if (length(source)-length(replace(source,item.old_text,'')))/length(item.old_text)<>1 then
      raise exception 'Unexpected definition of %',item.target;
    end if;
    execute replace(source,item.old_text,item.new_text);
  end loop;
end $patch$;
commit;
