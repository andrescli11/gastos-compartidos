\set ON_ERROR_STOP on
-- Synthetic financial fixtures only. The entire test is rolled back.
begin;
insert into app_private.participants(id,trip_id,display_name) values
 ('b7100000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','Bilateral A'),
 ('b7100000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','Bilateral B'),
 ('b7100000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001','Bilateral C');
insert into app_private.access_links(id,trip_id,participant_id,role,token_hash) values
 ('b7200000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','b7100000-0000-4000-8000-000000000001','participant',repeat('1',64)),
 ('b7200000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','b7100000-0000-4000-8000-000000000002','participant',repeat('2',64)),
 ('b7200000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001','b7100000-0000-4000-8000-000000000003','participant',repeat('3',64)),
 ('b7200000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000001',null,'admin',repeat('4',64));
insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values
 ('00000000-0000-4000-8000-000000000001','b7200000-0000-4000-8000-000000000001',repeat('1',64),1,now()+interval '1 hour'),
 ('00000000-0000-4000-8000-000000000001','b7200000-0000-4000-8000-000000000002',repeat('2',64),1,now()+interval '1 hour'),
 ('00000000-0000-4000-8000-000000000001','b7200000-0000-4000-8000-000000000003',repeat('3',64),1,now()+interval '1 hour'),
 ('00000000-0000-4000-8000-000000000001','b7200000-0000-4000-8000-000000000004',repeat('4',64),1,now()+interval '1 hour');
do $$
declare
 a text:='b7100000-0000-4000-8000-000000000001'; b text:='b7100000-0000-4000-8000-000000000002'; c text:='b7100000-0000-4000-8000-000000000003';
 state jsonb; expense jsonb; e_ab text; e_ba text; e_ac text; e_usd text;
 command jsonb; original jsonb; event jsonb; key uuid; event_one text; event_net text; event_other text; legacy_id text;
 failed boolean; count_before bigint; paid_original timestamptz;
begin
 set local role cusco_bff;
 state:=app_api.payment_context(repeat('4',64));
 state:=app_api.mutate_payment(repeat('4',64),gen_random_uuid(),jsonb_build_object('operation','configure','mode','separate','expectedLedgerVersion',(state->>'ledgerVersion')::bigint));
 expense:=app_api.mutate_expense(repeat('4',64),gen_random_uuid(),jsonb_build_object('operation','create','payerId',b,'description','A owes B','spentOn','2026-01-01','amountMinor','100','currency','PEN','splits',jsonb_build_array(jsonb_build_object('participantId',a,'amountMinor','100')))); e_ab:=expense->>'id';
 expense:=app_api.mutate_expense(repeat('4',64),gen_random_uuid(),jsonb_build_object('operation','create','payerId',a,'description','B owes A','spentOn','2026-01-02','amountMinor','60','currency','PEN','splits',jsonb_build_array(jsonb_build_object('participantId',b,'amountMinor','60')))); e_ba:=expense->>'id';
 expense:=app_api.mutate_expense(repeat('4',64),gen_random_uuid(),jsonb_build_object('operation','create','payerId',a,'description','C owes A','spentOn','2026-01-03','amountMinor','20','currency','PEN','splits',jsonb_build_array(jsonb_build_object('participantId',c,'amountMinor','20')))); e_ac:=expense->>'id';
 expense:=app_api.mutate_expense(repeat('4',64),gen_random_uuid(),jsonb_build_object('operation','create','payerId',b,'description','USD remains separate','spentOn','2026-01-04','amountMinor','30','currency','USD','splits',jsonb_build_array(jsonb_build_object('participantId',a,'amountMinor','30')))); e_usd:=expense->>'id';
 state:=app_api.payment_context(repeat('1',64));
 command:=jsonb_build_object('operation','settle','participantId',b,'counterpartyId',a,'currency','PEN','kind','expense','expenseId',e_ab,'expectedLedgerVersion',(state->>'ledgerVersion')::bigint,'paidOn','2026-02-03');
 failed:=false;
 begin perform app_api.mutate_bilateral_payment(repeat('3',64),gen_random_uuid(),command); exception when insufficient_privilege then failed:=true; end;
 assert failed,'unrelated actor cannot record another pair payment';
 key:=gen_random_uuid();
 state:=app_api.mutate_bilateral_payment(repeat('2',64),key,command); original:=state;
 assert app_api.mutate_bilateral_payment(repeat('2',64),key,command)=original,'same key returns exact result without duplicate';
 event:=state->'bilateralEvents'->0; event_one:=event->>'id';
 assert event->>'amountMinor'='100' and event->>'offsetMinor'='0' and event->>'state'='confirmed';
 assert event->>'senderId'=a and event->>'receiverId'=b and event->>'paidOn'='2026-02-03';
 assert jsonb_array_length(state->'payments')=1 and state->'payments'->0->>'state'='confirmed','receiver registration is immediately confirmed';
 assert state->'payments'->0->>'paidOn'='2026-02-03';
 assert exists(select 1 from jsonb_array_elements(state->'expenses') item where item->>'id'=e_ab and item->>'spentOn'='2026-01-01'),'paidOn never rewrites expense date';
 failed:=false;
 begin perform app_api.mutate_bilateral_payment(repeat('2',64),key,command||'{"paidOn":"2026-02-04"}'); exception when unique_violation then failed:=true; end;
 assert failed,'same key different reviewed payload conflicts';
 command:=jsonb_build_object('operation','deny','id',event_one,'expectedPaymentVersion',1,'expectedLedgerVersion',(state->>'ledgerVersion')::bigint);
 failed:=false;
 begin perform app_api.mutate_bilateral_payment(repeat('1',64),gen_random_uuid(),command); exception when insufficient_privilege then failed:=true; end;
 assert failed,'sender cannot deny receipt';
 state:=app_api.mutate_bilateral_payment(repeat('2',64),gen_random_uuid(),command);
 assert state->'payments'->0->>'state'='rejected' and state->'payments'->0->'confirmedBy'='null'::jsonb,'rejected shape remains compatible with previous app parser';
 assert state->'payments'->0->>'originalConfirmedBy'='b7200000-0000-4000-8000-000000000002';
 assert (select item->>'remainingMinor' from jsonb_array_elements(state->'positions') item where item->>'expenseId'=e_ab)='100','denial releases attribution';

 -- Close 100 one way and 60 the other with exactly one 40-cent transfer.
 command:=jsonb_build_object('operation','settle','participantId',a,'counterpartyId',b,'currency','PEN','kind','net','expectedLedgerVersion',(state->>'ledgerVersion')::bigint);
 state:=app_api.mutate_bilateral_payment(repeat('1',64),gen_random_uuid(),command);
 event:=state->'bilateralEvents'->1; event_net:=event->>'id';
 assert event->>'amountMinor'='40' and event->>'offsetMinor'='60';
 assert event->>'paidOn'=((clock_timestamp() at time zone 'America/Lima')::date)::text,'default payment day uses Lima';
 assert (select sum((item->>'amountMinor')::numeric) from jsonb_array_elements(event->'allocations') item)=160;
 assert jsonb_array_length(state->'payments')=2,'netting never invents two gross cash transfers';
 assert state->'payments'->1->>'amountMinor'='40';
 assert (select sum((item->>'amountMinor')::numeric) from jsonb_array_elements(state->'payments'->1->'expenseAllocations') item)=40,'cash attribution excludes non-cash compensation';
 assert (select sum((item->>'remainingMinor')::numeric) from jsonb_array_elements(state->'positions') item where item->>'currency'='PEN' and item->>'expenseId' in (e_ab,e_ba))=0;
 assert (select item->>'remainingMinor' from jsonb_array_elements(state->'positions') item where item->>'expenseId'=e_usd)='30','PEN does not consume USD';
 failed:=false;
 begin perform app_api.mutate_payment(repeat('1',64),gen_random_uuid(),jsonb_build_object('operation','register','senderId',a,'receiverId',b,'amountMinor','1','currency','PEN','expectedLedgerVersion',(state->>'ledgerVersion')::bigint)); exception when serialization_failure then failed:=true; end;
 assert failed,'legacy general register cannot collect compensated expenses again';
 failed:=false;
 begin perform app_api.mutate_payment(repeat('4',64),gen_random_uuid(),jsonb_build_object('operation','void','id',event->>'paymentId','expectedPaymentVersion',1,'expectedLedgerVersion',(state->>'ledgerVersion')::bigint,'reason','Cannot reverse cash without offsets')); exception when object_not_in_prerequisite_state then failed:=true; end;
 assert failed,'legacy void cannot detach real cash from a net event';

 -- Editing one paid expense creates a warning for this pair only. A different
 -- counterparty remains settleable, even though a participant is shared.
 expense:=app_api.mutate_expense(repeat('4',64),gen_random_uuid(),jsonb_build_object('operation','update','id',e_ab,'expectedVersion',1,'payerId',b,'description','A owes B edited','spentOn','2026-01-01','amountMinor','50','currency','PEN','splits',jsonb_build_array(jsonb_build_object('participantId',a,'amountMinor','50'))));
 state:=app_api.payment_context(repeat('1',64));
 assert jsonb_array_length(state->'reconciliationRequired')>0;
 failed:=false;
 begin perform app_api.mutate_bilateral_payment(repeat('1',64),gen_random_uuid(),jsonb_build_object('operation','settle','participantId',a,'counterpartyId',b,'currency','PEN','kind','net','expectedLedgerVersion',(state->>'ledgerVersion')::bigint)); exception when invalid_parameter_value then failed:=true; end;
 assert failed,'affected pair blocks another settlement until reconciliation';
 state:=app_api.mutate_bilateral_payment(repeat('1',64),gen_random_uuid(),jsonb_build_object('operation','settle','participantId',a,'counterpartyId',c,'currency','PEN','kind','expense','expenseId',e_ac,'expectedLedgerVersion',(state->>'ledgerVersion')::bigint));
 event_other:=state->'bilateralEvents'->2->>'id';
 assert state->'bilateralEvents'->2->>'senderId'=c and state->'bilateralEvents'->2->>'receiverId'=a,'direction is derived, not selected actor';
 state:=app_api.mutate_bilateral_payment(repeat('2',64),gen_random_uuid(),jsonb_build_object('operation','deny','id',event_net,'expectedPaymentVersion',1,'expectedLedgerVersion',(state->>'ledgerVersion')::bigint));
 assert (select item->>'remainingMinor' from jsonb_array_elements(state->'positions') item where item->>'expenseId'=e_ab)='50';
 assert (select item->>'remainingMinor' from jsonb_array_elements(state->'positions') item where item->>'expenseId'=e_ba)='60','denying net restores every linked compensation';
 assert jsonb_array_length(state->'reconciliationRequired')=0;

 -- Legacy excess remains untouched until the receiver explicitly denies it.
 state:=app_api.mutate_payment(repeat('1',64),gen_random_uuid(),jsonb_build_object('operation','register','senderId',a,'receiverId',b,'amountMinor','100','currency','PEN','expectedLedgerVersion',(state->>'ledgerVersion')::bigint));
 legacy_id:=state->'payments'->3->>'id';
 state:=app_api.mutate_payment(repeat('2',64),gen_random_uuid(),jsonb_build_object('operation','confirm','id',legacy_id,'expectedPaymentVersion',1,'expectedLedgerVersion',(state->>'ledgerVersion')::bigint,'reviewedLedgerVersion',(state->>'ledgerVersion')::bigint));
 assert jsonb_array_length(state->'reconciliationRequired')>0;
 state:=app_api.mutate_bilateral_payment(repeat('2',64),gen_random_uuid(),jsonb_build_object('operation','deny','id',legacy_id,'expectedPaymentVersion',2,'expectedLedgerVersion',(state->>'ledgerVersion')::bigint));
 assert state->'payments'->3->>'state'='rejected' and state->'payments'->3->>'version'='3';
 assert state->'payments'->3->'confirmedBy'='null'::jsonb and state->'payments'->3->>'originalConfirmedBy'='b7200000-0000-4000-8000-000000000002';
 assert jsonb_array_length(state->'reconciliationRequired')=0;
 state:=app_api.mutate_bilateral_payment(repeat('1',64),gen_random_uuid(),jsonb_build_object('operation','deny','id',event_other,'expectedPaymentVersion',1,'expectedLedgerVersion',(state->>'ledgerVersion')::bigint));
 expense:=app_api.mutate_expense(repeat('4',64),gen_random_uuid(),jsonb_build_object('operation','update','id',e_ab,'expectedVersion',2,'payerId',b,'description','Balanced pair','spentOn','2026-01-01','amountMinor','60','currency','PEN','splits',jsonb_build_array(jsonb_build_object('participantId',a,'amountMinor','60'))));
 state:=app_api.payment_context(repeat('1',64)); count_before:=jsonb_array_length(state->'payments');
 state:=app_api.mutate_bilateral_payment(repeat('1',64),gen_random_uuid(),jsonb_build_object('operation','settle','participantId',a,'counterpartyId',b,'currency','PEN','kind','net','expectedLedgerVersion',(state->>'ledgerVersion')::bigint));
 event:=state->'bilateralEvents'->3;
 assert event->>'amountMinor'='0' and event->>'offsetMinor'='60' and event->'paymentId'='null'::jsonb;
 assert event->'senderId'='null'::jsonb and event->'receiverId'='null'::jsonb;
 assert jsonb_array_length(state->'payments')=count_before,'zero net creates only compensation, never a zero cash payment';
 failed:=false;
 begin perform app_api.mutate_payment(repeat('4',64),gen_random_uuid(),jsonb_build_object('operation','configure','mode','consolidated','rateNumerator','3','rateDenominator','1','expectedLedgerVersion',(state->>'ledgerVersion')::bigint)); exception when object_not_in_prerequisite_state then failed:=true; end;
 assert failed,'pure compensation locks the currency configuration even without confirmed cash';
 state:=app_api.mutate_bilateral_payment(repeat('2',64),gen_random_uuid(),jsonb_build_object('operation','deny','id',event->>'id','expectedPaymentVersion',1,'expectedLedgerVersion',(state->>'ledgerVersion')::bigint));
 assert (select sum((item->>'remainingMinor')::numeric) from jsonb_array_elements(state->'positions') item where item->>'currency'='PEN' and item->>'expenseId' in (e_ab,e_ba))=120,'either offset recipient can reverse a pure compensation';
 failed:=false;
 begin perform app_api.mutate_bilateral_payment(repeat('1',64),gen_random_uuid(),jsonb_build_object('operation','settle','participantId',a,'counterpartyId',b,'currency','PEN','kind','net','expectedLedgerVersion',(state->>'ledgerVersion')::bigint-1)); exception when serialization_failure then failed:=true; end;
 assert failed,'stale card snapshot cannot settle';
 failed:=false;
 begin perform app_api.mutate_bilateral_payment(repeat('1',64),gen_random_uuid(),jsonb_build_object('operation','settle','participantId',a,'counterpartyId',b,'currency','PEN','kind','net','paidOn','2026-02-30','expectedLedgerVersion',(state->>'ledgerVersion')::bigint)); exception when datetime_field_overflow then failed:=true; end;
 assert failed,'invalid actual payment dates rejected';
 state:=app_api.mutate_payment(repeat('4',64),gen_random_uuid(),jsonb_build_object('operation','configure','mode','consolidated','rateNumerator','3','rateDenominator','1','expectedLedgerVersion',(state->>'ledgerVersion')::bigint));
 assert state->'configuration'->>'mode'='consolidated','denying every financial effect releases configuration';
 reset role;
 assert (select count(*) from app_private.payments p where p.state='confirmed')=0;
 assert (select count(*) from app_private.payments where amount_minor=0)=0;
 assert (select count(*) from app_private.payments p where p.state='rejected' and confirmed_by is not null)=4,'confirmation history retained in database';
 assert (select count(*) from app_private.bilateral_events e where e.state='rejected')=4;
 assert not has_table_privilege('cusco_bff','app_private.bilateral_events','SELECT');
 assert not has_table_privilege('cusco_bff','app_private.bilateral_allocations','UPDATE');
 assert not has_function_privilege('anon','app_api.mutate_bilateral_payment(text,uuid,jsonb)','EXECUTE');
 assert not has_function_privilege('cusco_bff','app_private.mutate_payment_v2(text,uuid,jsonb)','EXECUTE');
end $$;
set constraints all immediate;
rollback;
