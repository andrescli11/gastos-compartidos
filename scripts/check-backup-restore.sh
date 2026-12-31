#!/usr/bin/env bash
set -euo pipefail
umask 077
# Destructive schema replacement is permitted only in the existing disposable CI
# database. This script refuses remote hosts and never reads production secrets.
if [[ "${CI:-}" != true || "${GITHUB_ACTIONS:-}" != true || \
  "${CUSCO_DB_TEST_DISPOSABLE:-}" != yes || "${PGDATABASE:-}" != cusco_test || \
  ! "${PGHOST:-}" =~ ^(127\.0\.0\.1|localhost|::1)$ ]]; then
  echo 'Restore rehearsal blocked: only the disposable loopback CI database is accepted.' >&2
  exit 1
fi
for tool in pg_dump pg_restore psql; do
  if ! command -v "$tool" >/dev/null; then
    echo 'Restore rehearsal requires PostgreSQL client utilities.' >&2
    exit 1
  fi
done
scratch_dir="$(mktemp -d)"
trap 'rm -rf -- "$scratch_dir"' EXIT
# Persist representative synthetic bilateral effects in this disposable instance.
# The subsequent dump must recover nonempty cash, compensation and denied history.
psql -X --no-password -v ON_ERROR_STOP=1 <<'SQL'
do $$
declare
  trip_id uuid := '00000000-0000-4000-8000-000000000001';
  people uuid[] := array[gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
  admin_id uuid := gen_random_uuid();
  session_hash text := md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  fixture record;
  event_id uuid;
  event_version integer;
  ledger bigint;
  result jsonb;
begin
  for i in 1..4 loop
    insert into app_private.participants(id,trip_id,display_name)
      values(people[i],trip_id,'Backup bilateral fixture '||i::text);
  end loop;
  insert into app_private.access_links(id,trip_id,role,token_hash)
    values(admin_id,trip_id,'admin',md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text));
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at)
    values(trip_id,admin_id,session_hash,1,now()+interval '1 hour');
  update app_private.trip set configuration_chosen_by=admin_id,configuration_chosen_at=now()
    where id=trip_id and configuration_chosen_by is null;
  for fixture in select * from (values
      (people[2],people[1],'100'::text),
      (people[1],people[2],'60'::text),
      (people[4],people[3],'50'::text),
      (people[3],people[4],'50'::text)) x(payer,beneficiary,minor)
  loop
    perform app_api.mutate_expense(session_hash,gen_random_uuid(),jsonb_build_object(
      'operation','create','payerId',fixture.payer,'description','Backup bilateral fixture',
      'spentOn','2026-01-01','amountMinor',fixture.minor,'currency','PEN',
      'splits',jsonb_build_array(jsonb_build_object('participantId',fixture.beneficiary,'amountMinor',fixture.minor))));
  end loop;
  select ledger_version into ledger from app_private.trip where id=trip_id;
  result:=app_api.mutate_bilateral_payment(session_hash,gen_random_uuid(),jsonb_build_object(
    'operation','settle','participantId',people[1],'counterpartyId',people[2],
    'currency','PEN','kind','net','expectedLedgerVersion',ledger));
  select id,version into event_id,event_version from app_private.bilateral_events
    where participant_id=people[1] and counterparty_id=people[2];
  select ledger_version into ledger from app_private.trip where id=trip_id;
  result:=app_api.mutate_bilateral_payment(session_hash,gen_random_uuid(),jsonb_build_object(
    'operation','deny','id',event_id,'expectedPaymentVersion',event_version,'expectedLedgerVersion',ledger));
  select ledger_version into ledger from app_private.trip where id=trip_id;
  result:=app_api.mutate_bilateral_payment(session_hash,gen_random_uuid(),jsonb_build_object(
    'operation','settle','participantId',people[1],'counterpartyId',people[2],
    'currency','PEN','kind','net','expectedLedgerVersion',ledger));
  select ledger_version into ledger from app_private.trip where id=trip_id;
  result:=app_api.mutate_bilateral_payment(session_hash,gen_random_uuid(),jsonb_build_object(
    'operation','settle','participantId',people[3],'counterpartyId',people[4],
    'currency','PEN','kind','net','expectedLedgerVersion',ledger));
  if (select count(*) from app_private.bilateral_events where created_by=admin_id)<>3
    or not exists(select 1 from app_private.bilateral_events where created_by=admin_id and state='confirmed' and amount_minor=0 and payment_id is null and offset_minor=50)
    or not exists(select 1 from app_private.bilateral_events where created_by=admin_id and state='confirmed' and amount_minor=40 and offset_minor=60)
    or not exists(select 1 from app_private.bilateral_events where created_by=admin_id and state='rejected' and amount_minor=40 and offset_minor=60) then
    raise exception 'Bilateral backup fixtures not representative';
  end if;
end $$;
SQL
# Recover nonempty group cash, denied history and explicit zero-cash effects.
psql -X --no-password -v ON_ERROR_STOP=1 -f "$(dirname -- "${BASH_SOURCE[0]}")/../db/tests/group-recovery-fixture.sql"
# Snapshot every private table, including future allocation/compensation tables,
# state, idempotency and audit rows. Never print the snapshot or its SQL result.
# Canonical row ordering avoids false differences for heap storage order changes.
query="$(psql -X --no-password -v ON_ERROR_STOP=1 -Atqc "select 'select jsonb_object_agg(table_name,records order by table_name) from (' || string_agg(format('select %L::text as table_name,coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), ''[]''::jsonb) as records from %I.%I t',tablename,schemaname,tablename),' union all ' order by tablename) || ') private_snapshot' from pg_tables where schemaname='app_private'")"
if [[ -z "$query" ]]; then
  echo 'Restore rehearsal failed: private schema inventory is empty.' >&2
  exit 1
fi
psql -X --no-password -v ON_ERROR_STOP=1 -Atqc "$query" > "$scratch_dir/before.json"
psql -X --no-password -v ON_ERROR_STOP=1 -qc "create role cusco_backup_once nologin; do \$\$ declare t record; begin for t in select tablename from pg_tables where schemaname='app_private' loop execute format('create policy cusco_backup_snapshot_read on app_private.%I for select to cusco_backup_once using (true)',t.tablename); end loop; end \$\$;"
pg_dump --format=custom --no-owner --no-acl --schema=app_private --schema=app_api \
  --no-password --file="$scratch_dir/synthetic.dump"
pg_restore --list "$scratch_dir/synthetic.dump" | python3 "$(dirname -- "${BASH_SOURCE[0]}")/filter-backup-toc.py" > "$scratch_dir/restore.list"
# Remove the credential and its policy before restore, as production backup does.
psql -X --no-password -v ON_ERROR_STOP=1 -qc "do \$\$ declare t record; begin for t in select tablename from pg_tables where schemaname='app_private' loop execute format('drop policy cusco_backup_snapshot_read on app_private.%I',t.tablename); end loop; end \$\$; drop role cusco_backup_once;"
# Restore into the same ephemeral CI database, after its financial suites pass.
# Whatever the application could call before must be callable once restored.
runtime_functions() {
  psql -X --no-password -v ON_ERROR_STOP=1 -Atqc "select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('app_private','app_api') and has_function_privilege('cusco_bff',p.oid,'EXECUTE') order by p.oid::regprocedure::text collate \"C\""
}
runtime_functions > "$scratch_dir/runtime-before.txt"
psql -X --no-password -v ON_ERROR_STOP=1 -qc 'drop schema app_api cascade; drop schema app_private cascade;' \
  > "$scratch_dir/drop.log" 2>&1
pg_restore --no-password --exit-on-error --no-owner --no-acl --use-list="$scratch_dir/restore.list" \
  --dbname="$PGDATABASE" "$scratch_dir/synthetic.dump"
# --no-acl deliberately strips runtime grants from an export. Reinstate only the
# reviewed API boundary, never blanket grants on private tables or functions.
psql -X --no-password -v ON_ERROR_STOP=1 -qc "alter default privileges revoke execute on functions from public; alter default privileges in schema app_private revoke all on tables from public; alter default privileges in schema app_private revoke execute on functions from public; alter default privileges in schema app_api revoke execute on functions from public; revoke all on schema app_private,app_api from public; revoke all on all tables in schema app_private from public,cusco_bff; revoke all on all functions in schema app_private,app_api from public,cusco_bff; grant usage on schema app_api to cusco_bff; grant execute on function app_api.mutate_expense(text,uuid,jsonb),app_api.list_expenses(text),app_api.consume_quota(text,text),app_api.exchange_link(text,text),app_api.session_context(text),app_api.logout_session(text),app_api.revoke_link(text,uuid),app_api.payment_context(text),app_api.mutate_payment(text,uuid,jsonb),app_api.list_access_links(text),app_api.rotate_access_link(text,uuid,uuid,integer,text),app_api.list_imports(text,uuid),app_api.mutate_import(text,uuid,jsonb),app_api.pin_users(),app_api.pin_verifier(uuid),app_api.exchange_pin(uuid,integer,integer,text,text),app_api.list_pin_users(text),app_api.manage_pin(text,uuid,uuid,integer,text,text),app_api.manage_pin_with_copy(text,uuid,uuid,integer,text,text,text),app_api.exchange_pin_with_copy(uuid,integer,integer,text,text,text),app_api.export_pin_credentials(text),app_api.mutate_bilateral_payment(text,uuid,jsonb),app_api.mutate_group_payment(text,uuid,jsonb),app_api.space_dashboard(text,date),app_api.space_create(text,uuid,text),app_api.space_people(text,uuid),app_api.space_member_add(text,uuid,uuid,text),app_api.space_image_set(text,uuid,bytea),app_api.space_image(text,uuid),app_api.personal_people(text,text[],integer),app_api.month_expenses(text,date),app_api.account_create(text,uuid,text,text,text),app_api.cross_space_review(text,uuid,text),app_api.cross_space_confirm(text,uuid,text,uuid,jsonb),app_api.cross_space_confirm(text,uuid,text,uuid,jsonb,date),app_api.person_spaces(text,uuid),app_api.cross_space_receipt(text,uuid),app_api.space_pin(text,uuid,boolean),app_api.space_organizer(text,uuid,uuid,boolean),app_api.login_begin(text,text,text),app_api.login_finish(uuid,integer,integer,text,text,text),app_api.invitation(text),app_api.invitation_register(text,uuid,text,text,text,text,text),app_api.invitation_link(text,text),app_api.pin_choose(text,uuid,text,text,text),app_api.contact_list(text),app_api.contact_save(text,uuid,text,text),app_api.contact_remove(text,uuid),app_api.contact_invite(text,uuid,text),app_api.user_list(text),app_api.user_create(text,uuid,text,text,text,text),app_api.user_edit(text,uuid,text,text),app_api.user_pin_link(text,uuid,text),app_api.user_disable(text,uuid),app_api.space_members_add(text,uuid,uuid[]),app_api.space_create_with(text,uuid,text,uuid[]),app_api.space_balance_type(text,uuid,text),app_api.space_create_with(text,uuid,text,uuid[],text),app_api.cover_preview(text,jsonb,boolean,boolean),app_api.cover_confirm(text,uuid,jsonb,boolean,boolean),app_api.cover_options(text,uuid,text),app_api.move_options(text,uuid[]),app_api.move_preview(text,jsonb,uuid,uuid[]),app_api.move_confirm(text,uuid,jsonb,uuid,uuid[]),app_api.expense_hints(text),app_api.split_view(text,text,text),app_api.split_join(text,text,text,text),app_api.split_choose(text,text,text,jsonb),app_api.split_open(text,uuid,uuid,text,text,integer,jsonb),app_api.split_state(text,uuid),app_api.split_change(text,uuid,jsonb),app_api.split_finish(text,uuid,uuid,integer,jsonb),app_api.expense_share(text,uuid,jsonb) to cusco_bff;"
runtime_functions > "$scratch_dir/runtime-after.txt"
diff "$scratch_dir/runtime-before.txt" "$scratch_dir/runtime-after.txt"
psql -X --no-password -v ON_ERROR_STOP=1 <<'SQL'
begin;
create function app_api.__restore_default_acl_probe() returns boolean language sql as 'select true';
do $$
begin
  if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where n.nspname in ('app_private','app_api') and a.grantee=0 and a.privilege_type='EXECUTE') then
    raise exception 'Public function execution restored unexpectedly';
  end if;
  if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='app_private' and c.relkind='r' and (not c.relrowsecurity or has_table_privilege('cusco_bff',c.oid,'SELECT'))) then
    raise exception 'Private table boundary not restored';
  end if;
  if has_function_privilege('cusco_bff','app_api.__restore_default_acl_probe()','EXECUTE') then
    raise exception 'Unreviewed future function granted to runtime';
  end if;
  if not has_function_privilege('cusco_bff','app_api.list_expenses(text)','EXECUTE') or not has_function_privilege('cusco_bff','app_api.mutate_import(text,uuid,jsonb)','EXECUTE') or not has_function_privilege('cusco_bff','app_api.mutate_bilateral_payment(text,uuid,jsonb)','EXECUTE') or not has_function_privilege('cusco_bff','app_api.mutate_group_payment(text,uuid,jsonb)','EXECUTE') then
    raise exception 'Required API permission missing';
  end if;
end $$;
rollback;
SQL
psql -X --no-password -v ON_ERROR_STOP=1 -Atqc "$query" > "$scratch_dir/after.json"
if ! cmp -s -- "$scratch_dir/before.json" "$scratch_dir/after.json"; then
  echo 'Restore rehearsal failed: financial snapshots differ (details withheld).' >&2
  exit 1
fi
# Exercise the public v1 signatures on the restored additive schema, with BFF
# permissions. Old registrations must not recapture a fully compensated pair and
# old void/reject paths must not detach real cash from its offset event.
psql -X --no-password -v ON_ERROR_STOP=1 <<'SQL'
begin;
do $$
declare
  event app_private.bilateral_events;
  cash app_private.payments;
  session_hash text;
  snapshot jsonb;
  refused boolean;
begin
  select e.* into event from app_private.bilateral_events e
    join app_private.participants p on p.id=e.participant_id
    where e.state='confirmed' and e.amount_minor=40 and e.offset_minor=60
      and p.display_name='Backup bilateral fixture 1'
    order by e.created_at desc,e.id limit 1;
  if not found then raise exception 'Restored bilateral fixture missing'; end if;
  select * into cash from app_private.payments where id=event.payment_id;
  select s.token_hash into session_hash from app_private.sessions s
    where s.link_id=event.created_by and s.revoked_at is null and s.expires_at>now()
    order by s.created_at desc limit 1;
  if session_hash is null then raise exception 'Restored compatibility session missing'; end if;
  perform set_config('role','cusco_bff',true);
  snapshot:=app_api.payment_context(session_hash);
  if not(snapshot ?& array['ledgerVersion','configuration','configurationChosenBy','participants','expenses','payments','actor'])
    or exists(select 1 from jsonb_array_elements(snapshot->'positions') p
      where ((p->>'senderId'=event.participant_id::text and p->>'receiverId'=event.counterparty_id::text)
        or (p->>'senderId'=event.counterparty_id::text and p->>'receiverId'=event.participant_id::text))
        and p->>'currency'=event.currency and (p->>'remainingMinor')::numeric<>0) then
    raise exception 'Legacy context misses compensated attribution';
  end if;
  refused:=false;
  begin
    perform app_api.mutate_payment(session_hash,gen_random_uuid(),jsonb_build_object(
      'operation','register','senderId',event.sender_id,'receiverId',event.receiver_id,
      'amountMinor','1','currency',event.currency,'expectedLedgerVersion',snapshot->'ledgerVersion'));
  exception when sqlstate '40001' or sqlstate '55000' then refused:=true;
  end;
  if not refused then raise exception 'Legacy registration recaptured settled debt'; end if;
  refused:=false;
  begin
    perform app_api.mutate_payment(session_hash,gen_random_uuid(),jsonb_build_object(
      'operation','void','id',cash.id,'reason','Compatibility rehearsal',
      'expectedPaymentVersion',cash.version,'expectedLedgerVersion',snapshot->'ledgerVersion'));
  exception when sqlstate '55000' then refused:=true;
  end;
  if not refused then raise exception 'Legacy void separated linked compensation'; end if;
end $$;
rollback;
SQL
# Resolve only this rehearsal's confirmed synthetic events through the public
# transition API. Preserve every row and audit record; later HTTP fixtures can
# then choose their own currency mode without bypassing the configuration lock.
psql -X --no-password -v ON_ERROR_STOP=1 <<'SQL'
do $$
declare
  effect record;
  session_hash text;
  snapshot jsonb;
begin
  for effect in
    select e.* from app_private.bilateral_events e
      join app_private.participants p on p.id=e.participant_id
      where e.state='confirmed' and p.display_name in ('Backup bilateral fixture 1','Backup bilateral fixture 3')
      order by e.created_at,e.id
  loop
    select s.token_hash into session_hash from app_private.sessions s
      where s.link_id=effect.created_by and s.revoked_at is null and s.expires_at>clock_timestamp()
      order by s.created_at desc limit 1;
    if session_hash is null then raise exception 'Restored fixture session missing'; end if;
    snapshot:=app_api.payment_context(session_hash);
    perform app_api.mutate_bilateral_payment(session_hash,gen_random_uuid(),jsonb_build_object(
      'operation','deny','id',effect.id,'expectedPaymentVersion',effect.version,
      'expectedLedgerVersion',snapshot->'ledgerVersion'));
  end loop;
  if exists(select 1 from app_private.bilateral_events e join app_private.participants p on p.id=e.participant_id
    where e.state='confirmed' and p.display_name like 'Backup bilateral fixture %') then
    raise exception 'Rehearsal left active compensation effects';
  end if;
end $$;
SQL
# Exercise the restored group boundary as BFF, then deny only this rehearsal's
# active synthetic events through their public transition API.
psql -X --no-password -v ON_ERROR_STOP=1 <<'SQL'
do $$
declare effect record; session_hash text; state jsonb; rejected boolean; restored_event uuid;
begin
 select e.id into restored_event from app_private.group_events e where e.state='confirmed' and e.amount_minor=100 and exists(select 1 from app_private.participants p where p.id=any(e.involved_participants) and p.display_name like 'Backup group fixture %') order by e.created_ledger_version limit 1;
 if restored_event is null then raise exception 'Restored group fixture missing'; end if;
 for effect in select e.* from app_private.group_events e where e.state='confirmed' and exists(select 1 from app_private.participants p where p.id=any(e.involved_participants) and p.display_name like 'Backup group fixture %') order by e.created_ledger_version loop
  select s.token_hash into session_hash from app_private.sessions s where s.link_id=effect.created_by and s.revoked_at is null and s.expires_at>clock_timestamp() order by s.created_at desc limit 1;
  if session_hash is null then raise exception 'Restored group session missing'; end if;
  perform set_config('role','cusco_bff',true);
  state:=app_api.payment_context(session_hash);
  if not(state ?& array['groupEvents','groupApplications','groupCredits','groupCycles']) then raise exception 'Restored group read boundary missing'; end if;
  if effect.payment_id is not null then
   rejected:=false;
   begin perform app_api.mutate_payment(session_hash,gen_random_uuid(),jsonb_build_object('operation','void','id',effect.payment_id,'expectedPaymentVersion',2,'expectedLedgerVersion',state->'ledgerVersion','reason','Synthetic group compatibility')); exception when sqlstate '55000' then rejected:=true; end;
   if not rejected then raise exception 'Legacy API detached restored group cash'; end if;
  end if;
  perform app_api.mutate_group_payment(session_hash,gen_random_uuid(),jsonb_build_object('operation','group-deny','id',effect.id,'expectedPaymentVersion',effect.version,'expectedLedgerVersion',state->'ledgerVersion'));
  perform set_config('role','none',true);
 end loop;
 if exists(select 1 from app_private.group_events e where e.state='confirmed' and exists(select 1 from app_private.participants p where p.id=any(e.involved_participants) and p.display_name like 'Backup group fixture %')) then raise exception 'Group recovery left active rehearsal effects'; end if;
end $$;
SQL
echo 'Backup/restore rehearsal passed in the existing disposable CI database.'
