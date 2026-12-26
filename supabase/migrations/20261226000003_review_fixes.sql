begin;

-- Corrections from the independent review of ADR033/ADR034. As in the previous
-- migration, each replacement must match once or everything is rolled back.

-- Any valid login of the same participant opens the same account. Participants
-- migrated with more than one PIN would otherwise be authenticated but locked out.
create function app_private.account_for_link(p_link app_private.access_links) returns uuid
language sql stable set search_path='' as $$
  select id from (
    select a.id,0 as priority from app_private.accounts a where a.login_link_id=p_link.id
    union all
    select a.id,1 from app_private.access_links l
      join app_private.space_members m on m.link_id=l.id
      join app_private.accounts a on a.id=m.account_id and a.login_link_id is not null
      where p_link.participant_id is not null and l.trip_id=p_link.trip_id and l.participant_id=p_link.participant_id
  ) candidates order by priority limit 1;
$$;

do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('app_private.require_session(text)','if scope is null then return anchor; end if;',
     'if scope is null then
    -- Without an explicit space only the trip ledger may be used. New accounts
    -- are anchored in their Personal space and must never write there by default.
    if anchor.trip_id<>''00000000-0000-4000-8000-000000000001'' then raise exception using errcode=''42501'',message=''space_required''; end if;
    return anchor;
  end if;'),
    ('app_private.require_session(text)','where a.login_link_id=anchor.id and','where a.id=app_private.account_for_link(anchor) and'),
    ('app_private.require_account(text)','where login_link_id=actor.id;','where id=app_private.account_for_link(actor);'),
    -- FOR UPDATE conflicted with the foreign-key locks of a simultaneous
    -- confirmation by the other person and could deadlock.
    ('app_api.space_create(text,uuid,text)','where id=account.id for update;','where id=account.id for no key update;'),
    ('app_api.cross_space_confirm(text,uuid,text,uuid,jsonb)','where id=account.id for update;','where id=account.id for no key update;'),
    -- A general payment after a cross-space settlement needs current attribution.
    ('app_api.mutate_payment(text,uuid,jsonb)',
     'and exists(select 1 from app_private.group_events e where e.trip_id=actor.trip_id and e.state=''confirmed'' and e.currency=p_command->>''currency'') then',
     'and (exists(select 1 from app_private.group_events e where e.trip_id=actor.trip_id and e.state=''confirmed'' and e.currency=p_command->>''currency'')
   or exists(select 1 from app_private.cross_space_effects x cross join lateral jsonb_array_elements(x.applications) leg where x.trip_id=actor.trip_id and leg->>''currency''=p_command->>''currency'')) then')
  ) as patches(target,old_text,new_text)
  loop
    source:=pg_get_functiondef(item.target::regprocedure);
    if (length(source)-length(replace(source,item.old_text,'')))/length(item.old_text)<>1 then
      raise exception 'Unexpected definition of %',item.target;
    end if;
    execute replace(source,item.old_text,item.new_text);
  end loop;
end $patch$;

-- Enabling a PIN for a participant migrated without a valid login completes
-- their existing account instead of leaving a login that opens nothing.
create function app_private.adopt_pin_login(p_link uuid) returns void
language plpgsql set search_path='' as $$
declare owner uuid;
begin
  select m.account_id into owner from app_private.access_links target
    join app_private.access_links l on l.trip_id=target.trip_id and l.participant_id=target.participant_id
    join app_private.space_members m on m.link_id=l.id
    join app_private.accounts a on a.id=m.account_id and a.login_link_id is null
    where target.id=p_link and target.revoked_at is null
      and (target.expires_at is null or target.expires_at>clock_timestamp())
    for no key update of a;
  if not found then return; end if;
  update app_private.accounts set login_link_id=p_link where id=owner;
  if not exists(select 1 from app_private.trip where owner_account_id=owner and space_kind='personal') then
    perform app_private.make_personal_space(owner);
  end if;
end $$;
create function app_private.adopt_pin_login_trigger() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform app_private.adopt_pin_login(new.link_id);
  return null;
end $$;
create trigger adopt_pin_login after insert or update of enabled on app_private.pin_credentials
for each row when (new.enabled) execute function app_private.adopt_pin_login_trigger();
do $$
declare item record;
begin
  for item in select link_id from app_private.pin_credentials where enabled order by updated_at desc,link_id loop
    perform app_private.adopt_pin_login(item.link_id);
  end loop;
end $$;

revoke all on function app_private.account_for_link(app_private.access_links),app_private.adopt_pin_login(uuid),
  app_private.adopt_pin_login_trigger() from public,cusco_bff;
commit;
