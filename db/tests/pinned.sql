-- Pinned spaces: private to each account. Run in the disposable database.
begin;
do $$
declare
  owner uuid:=gen_random_uuid(); friend uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid(); person uuid;
  h jsonb:='{}'; casa uuid; playa uuid; personal uuid; loose uuid; attempt text; names text; saved timestamptz;
begin
  foreach person in array array[owner,friend,stranger] loop
    h:=h||jsonb_build_object(person,md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text));
    insert into app_private.accounts(id,display_name) values(person,'Persona');
    perform app_private.make_personal_space(person);
    update app_private.accounts set login_link_id=(select link_id from app_private.space_members where account_id=person) where id=person;
    insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at)
      select l.trip_id,l.id,h->>person::text,l.version,clock_timestamp()+interval '1 hour'
      from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.account_id=person;
  end loop;
  casa:=(app_api.space_create(h->>owner::text,gen_random_uuid(),'Casa')->>'id')::uuid;
  playa:=(app_api.space_create(h->>owner::text,gen_random_uuid(),'Playa')->>'id')::uuid;
  -- Only contacts, or people of a shared space, can be added.
  insert into app_private.contacts(owner_id,person_id,name) select a.id,b.id,b.display_name from app_private.accounts a cross join app_private.accounts b where a.id<>b.id on conflict do nothing;
  perform app_api.space_member_add(h->>owner::text,playa,friend,null);
  insert into app_private.trip(name,space_kind,owner_account_id,loose) values('Personal','shared',owner,true) returning id into loose;
  perform app_private.add_space_member(loose,owner);
  select id into personal from app_private.trip where owner_account_id=owner and space_kind='personal';

  perform app_api.space_pin(h->>owner::text,playa,true);
  select pinned_at into saved from app_private.space_members where account_id=owner and trip_id=playa;
  perform app_api.space_pin(h->>owner::text,casa,true);
  perform app_api.space_pin(h->>owner::text,playa,true);
  if saved is distinct from (select pinned_at from app_private.space_members where account_id=owner and trip_id=playa)
    then raise exception 'a retry moved the space'; end if;
  select string_agg(s->>'name'||case when (s->>'pinned')::boolean then '*' else '' end,',' order by n) into names
    from jsonb_array_elements(app_api.space_dashboard(h->>owner::text,'2026-12-01')->'spaces') with ordinality x(s,n)
    where not (s->>'loose')::boolean;
  if names<>'Playa*,Casa*,Personal' then raise exception 'wrong order: %',names; end if;
  select string_agg(s->>'name'||case when (s->>'pinned')::boolean then '*' else '' end,',' order by n) into names
    from jsonb_array_elements(app_api.space_dashboard(h->>friend::text,'2026-12-01')->'spaces') with ordinality x(s,n);
  if names<>'Personal,Playa' then raise exception 'another account was affected: %',names; end if;
  perform app_api.space_pin(h->>owner::text,playa,false);
  perform app_api.space_pin(h->>owner::text,personal,true);
  if (select count(*) from app_private.space_members where account_id=owner and pinned_at is not null)<>2
    then raise exception 'not unpinned'; end if;

  foreach attempt in array array[
    format('select app_api.space_pin(%L,%L,true)',h->>stranger::text,playa),
    format('select app_api.space_pin(%L,%L,true)',h->>friend::text,casa),
    format('select app_api.space_pin(%L,%L,true)',h->>friend::text,personal),
    format('select app_api.space_pin(%L,%L,true)',h->>owner::text,loose),
    format('select app_api.space_pin(%L,%L,true)',h->>owner::text,gen_random_uuid())
  ] loop
    begin execute attempt; raise exception 'allowed: %',left(attempt,40);
    exception when insufficient_privilege then null; end;
  end loop;
  update app_private.access_links set revoked_at=clock_timestamp() where id=(select link_id from app_private.space_members where account_id=friend and trip_id=playa);
  begin perform app_api.space_pin(h->>friend::text,playa,true); raise exception 'allowed a revoked member';
  exception when insufficient_privilege then null; end;
  if has_table_privilege('cusco_bff','app_private.space_members','UPDATE') then raise exception 'private table exposed'; end if;
end $$;
rollback;
