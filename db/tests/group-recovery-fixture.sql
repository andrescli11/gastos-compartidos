-- Synthetic committed recovery fixtures, only for disposable CI runners.
do $$
declare
 people uuid[]:=array[gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
 admin_id uuid:=gen_random_uuid(); session_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
 v_state jsonb; first_event uuid; row record;
begin
 for i in 1..3 loop insert into app_private.participants(id,trip_id,display_name) values(people[i],'00000000-0000-4000-8000-000000000001','Backup group fixture '||i::text); end loop;
 insert into app_private.access_links(id,trip_id,role,token_hash) values(admin_id,'00000000-0000-4000-8000-000000000001','admin',md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text));
 insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values('00000000-0000-4000-8000-000000000001',admin_id,session_hash,1,clock_timestamp()+interval '1 hour');
 for row in select * from (values(people[2],people[1]),(people[3],people[2])) x(payer,debtor) loop
  perform app_api.mutate_expense(session_hash,gen_random_uuid(),jsonb_build_object('operation','create','payerId',row.payer,'description','Backup group fixture chain','spentOn','2026-01-01','amountMinor','100','currency','PEN','splits',jsonb_build_array(jsonb_build_object('participantId',row.debtor,'amountMinor','100'))));
 end loop;
 v_state:=app_api.payment_context(session_hash);
 v_state:=app_api.mutate_group_payment(session_hash,gen_random_uuid(),jsonb_build_object('operation','group-settle','senderId',people[1],'receiverId',people[3],'currency','PEN','amountMinor','100','expectedLedgerVersion',v_state->'ledgerVersion'));
 select id into first_event from app_private.group_events where created_by=admin_id;
 v_state:=app_api.mutate_group_payment(session_hash,gen_random_uuid(),jsonb_build_object('operation','group-deny','id',first_event,'expectedPaymentVersion',1,'expectedLedgerVersion',v_state->'ledgerVersion'));
 v_state:=app_api.mutate_group_payment(session_hash,gen_random_uuid(),jsonb_build_object('operation','group-settle','senderId',people[1],'receiverId',people[3],'currency','PEN','amountMinor','100','expectedLedgerVersion',v_state->'ledgerVersion'));
 for row in select * from (values(people[2],people[1]),(people[3],people[2]),(people[1],people[3])) x(payer,debtor) loop
  perform app_api.mutate_expense(session_hash,gen_random_uuid(),jsonb_build_object('operation','create','payerId',row.payer,'description','Backup group fixture cycle','spentOn','2026-01-02','amountMinor','30','currency','PEN','splits',jsonb_build_array(jsonb_build_object('participantId',row.debtor,'amountMinor','30'))));
 end loop;
 v_state:=app_api.payment_context(session_hash);
 v_state:=app_api.mutate_group_payment(session_hash,gen_random_uuid(),jsonb_build_object('operation','group-consolidate','currency','PEN','expectedLedgerVersion',v_state->'ledgerVersion'));
 if (select count(*) from app_private.group_events where created_by=admin_id)<>3
  or not exists(select 1 from app_private.group_events where created_by=admin_id and state='confirmed' and amount_minor=0 and payment_id is null)
  or not exists(select 1 from app_private.group_events where created_by=admin_id and state='confirmed' and amount_minor=100 and payment_id is not null)
  or not exists(select 1 from app_private.group_events where created_by=admin_id and state='rejected' and amount_minor=100 and payment_id is not null) then raise exception 'Group recovery fixtures not representative'; end if;
end $$;
