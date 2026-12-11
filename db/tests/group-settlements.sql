\set ON_ERROR_STOP on
-- Synthetic fixtures; each independent scenario rolls back entirely.

-- chain, authentication, idempotency, dates and legacy links
begin;

create function pg_temp.gp(i integer) returns uuid language sql immutable as $$ select ('c7100000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.gl(i integer) returns uuid language sql immutable as $$ select ('c7200000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.gh(i integer) returns text language sql immutable as $$ select repeat('c'||i::text,32) $$;
create function pg_temp.gs(i integer default 8) returns jsonb language sql as $$ select app_api.payment_context(pg_temp.gh(i)) $$;
create function pg_temp.ge(p integer,d integer,n text,c text default 'PEN') returns uuid language plpgsql as $$ declare expense jsonb; begin
 expense:=app_api.mutate_expense(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','create','payerId',pg_temp.gp(p),'description','Group SQL synthetic fixture','spentOn','2026-01-01','amountMinor',n,'currency',c,'splits',jsonb_build_array(jsonb_build_object('participantId',pg_temp.gp(d),'amountMinor',n)))); return (expense->>'id')::uuid; end $$;
create function pg_temp.gpay(s integer,r integer,n text,c text default 'PEN',actor integer default 8) returns jsonb language sql as $$ select app_api.mutate_group_payment(pg_temp.gh(actor),gen_random_uuid(),jsonb_build_object('operation','group-settle','senderId',pg_temp.gp(s),'receiverId',pg_temp.gp(r),'currency',c,'amountMinor',n,'expectedLedgerVersion',pg_temp.gs(actor)->'ledgerVersion')) $$;
create function pg_temp.gdeny(id uuid,actor integer default 8) returns jsonb language plpgsql as $$ declare state jsonb; version integer; begin state:=pg_temp.gs(actor); select (e->>'version')::integer into version from jsonb_array_elements(state->'groupEvents') e where e->>'id'=id::text; return app_api.mutate_group_payment(pg_temp.gh(actor),gen_random_uuid(),jsonb_build_object('operation','group-deny','id',id,'expectedPaymentVersion',version,'expectedLedgerVersion',state->'ledgerVersion')); end $$;
do $$ begin
 for i in 1..7 loop insert into app_private.participants(id,trip_id,display_name) values(pg_temp.gp(i),'00000000-0000-4000-8000-000000000001','Group SQL fixture '||i::text); end loop;
 for i in 1..8 loop
  insert into app_private.access_links(id,trip_id,participant_id,role,token_hash) values(pg_temp.gl(i),'00000000-0000-4000-8000-000000000001',case when i<8 then pg_temp.gp(i) else null end,case when i<8 then 'participant' else 'admin' end,pg_temp.gh(i));
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values('00000000-0000-4000-8000-000000000001',pg_temp.gl(i),pg_temp.gh(i),1,clock_timestamp()+interval '1 hour');
 end loop;
 perform app_api.mutate_payment(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','configure','mode','separate','expectedLedgerVersion',pg_temp.gs()->'ledgerVersion'));
end $$;
do $$ begin execute format('grant usage on schema %s to cusco_bff',pg_my_temp_schema()::regnamespace); end $$;
grant execute on function pg_temp.gp(integer),pg_temp.gl(integer),pg_temp.gh(integer),pg_temp.gs(integer),pg_temp.ge(integer,integer,text,text),pg_temp.gpay(integer,integer,text,text,integer),pg_temp.gdeny(uuid,integer) to cusco_bff;
set local role cusco_bff;

do $$

declare ab uuid; bc uuid; usd uuid; state jsonb; cmd jsonb; original jsonb; event jsonb; key uuid:=gen_random_uuid(); refused boolean; op text;
begin
 ab:=pg_temp.ge(2,1,'100'); bc:=pg_temp.ge(3,2,'100'); usd:=pg_temp.ge(3,1,'30','USD'); state:=pg_temp.gs();
 cmd:=jsonb_build_object('operation','group-settle','senderId',pg_temp.gp(1),'receiverId',pg_temp.gp(3),'currency','PEN','amountMinor','100','paidOn','2026-02-03','expectedLedgerVersion',state->'ledgerVersion');
 refused:=false; begin perform app_api.mutate_group_payment(pg_temp.gh(7),gen_random_uuid(),cmd); exception when insufficient_privilege then refused:=true; end; assert refused,'unrelated actor cannot record a group payment';
 state:=app_api.mutate_group_payment(pg_temp.gh(1),key,cmd); original:=state;
 assert app_api.mutate_group_payment(pg_temp.gh(1),key,cmd)=original,'duplicate key returns exact original result';
 refused:=false; begin perform app_api.mutate_group_payment(pg_temp.gh(1),key,cmd||'{"amountMinor":"99"}'); exception when unique_violation then refused:=true; end; assert refused,'reusing key with different amount conflicts';
 event:=state->'groupEvents'->0;
 assert event->>'amountMinor'='100' and event->>'state'='confirmed' and event->>'paidOn'='2026-02-03';
 assert jsonb_array_length(state->'groupApplications')=2 and jsonb_array_length(state->'groupCredits')=0,'indirect payment closes both chain obligations';
 assert not exists(select 1 from jsonb_array_elements(state->'positions') p where p->>'expenseId' in (ab::text,bc::text) and p->>'remainingMinor'<>'0');
 assert (select p->>'remainingMinor' from jsonb_array_elements(state->'positions') p where p->>'expenseId'=usd::text)='30','PEN does not consume USD';
 assert jsonb_array_length(state->'reconciliationRequired')=0,'group cash never becomes administrative legacy excess';
 for op in select unnest(array['confirm','reject','void']) loop
  refused:=false; begin perform app_api.mutate_payment(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation',op,'id',event->>'paymentId','expectedPaymentVersion',2,'expectedLedgerVersion',state->'ledgerVersion','reason','Synthetic guard')); exception when object_not_in_prerequisite_state then refused:=true; end; assert refused,'v1 cannot detach linked group cash';
 end loop;
 refused:=false; begin perform app_api.mutate_bilateral_payment(pg_temp.gh(3),gen_random_uuid(),jsonb_build_object('operation','deny','id',event->>'paymentId','expectedPaymentVersion',2,'expectedLedgerVersion',state->'ledgerVersion')); exception when object_not_in_prerequisite_state then refused:=true; end; assert refused,'bilateral deny cannot detach group cash';
 refused:=false; begin perform app_api.mutate_payment(pg_temp.gh(1),gen_random_uuid(),jsonb_build_object('operation','register','senderId',pg_temp.gp(1),'receiverId',pg_temp.gp(2),'currency','PEN','amountMinor','1','expectedLedgerVersion',state->'ledgerVersion')); exception when serialization_failure then refused:=true; end; assert refused,'v1 cannot recapture group-closed shares';
 refused:=false; begin perform pg_temp.gdeny((event->>'id')::uuid,1); exception when insufficient_privilege then refused:=true; end; assert refused,'sender cannot deny receipt';
 state:=pg_temp.gdeny((event->>'id')::uuid,3);
 assert state->'groupEvents'->0->>'state'='rejected' and state->'payments'->0->>'state'='rejected';
 assert state->'payments'->0->'confirmedBy'='null'::jsonb and state->'payments'->0->>'originalConfirmedBy'=pg_temp.gl(1)::text;
 assert (select sum((p->>'remainingMinor')::numeric) from jsonb_array_elements(state->'positions') p where p->>'currency'='PEN')=200,'denial reopens the original chain';
 assert jsonb_array_length(state->'groupApplications')=0 and jsonb_array_length(state->'groupCredits')=0;
 set constraints all immediate;
 reset role;
 assert not has_function_privilege('anon','app_api.mutate_group_payment(text,uuid,jsonb)','EXECUTE');
 assert has_function_privilege('cusco_bff','app_api.mutate_group_payment(text,uuid,jsonb)','EXECUTE');
 assert not has_function_privilege('cusco_bff','app_private.mutate_group_core(text,uuid,jsonb,text)','EXECUTE');
 assert not has_table_privilege('cusco_bff','app_private.group_events','SELECT');
end
 $$;
set constraints all immediate;
rollback;

-- cross-component transfers, immutable history and later cash preservation
begin;

create function pg_temp.gp(i integer) returns uuid language sql immutable as $$ select ('c7100000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.gl(i integer) returns uuid language sql immutable as $$ select ('c7200000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.gh(i integer) returns text language sql immutable as $$ select repeat('c'||i::text,32) $$;
create function pg_temp.gs(i integer default 8) returns jsonb language sql as $$ select app_api.payment_context(pg_temp.gh(i)) $$;
create function pg_temp.ge(p integer,d integer,n text,c text default 'PEN') returns uuid language plpgsql as $$ declare expense jsonb; begin
 expense:=app_api.mutate_expense(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','create','payerId',pg_temp.gp(p),'description','Group SQL synthetic fixture','spentOn','2026-01-01','amountMinor',n,'currency',c,'splits',jsonb_build_array(jsonb_build_object('participantId',pg_temp.gp(d),'amountMinor',n)))); return (expense->>'id')::uuid; end $$;
create function pg_temp.gpay(s integer,r integer,n text,c text default 'PEN',actor integer default 8) returns jsonb language sql as $$ select app_api.mutate_group_payment(pg_temp.gh(actor),gen_random_uuid(),jsonb_build_object('operation','group-settle','senderId',pg_temp.gp(s),'receiverId',pg_temp.gp(r),'currency',c,'amountMinor',n,'expectedLedgerVersion',pg_temp.gs(actor)->'ledgerVersion')) $$;
create function pg_temp.gdeny(id uuid,actor integer default 8) returns jsonb language plpgsql as $$ declare state jsonb; version integer; begin state:=pg_temp.gs(actor); select (e->>'version')::integer into version from jsonb_array_elements(state->'groupEvents') e where e->>'id'=id::text; return app_api.mutate_group_payment(pg_temp.gh(actor),gen_random_uuid(),jsonb_build_object('operation','group-deny','id',id,'expectedPaymentVersion',version,'expectedLedgerVersion',state->'ledgerVersion')); end $$;
do $$ begin
 for i in 1..7 loop insert into app_private.participants(id,trip_id,display_name) values(pg_temp.gp(i),'00000000-0000-4000-8000-000000000001','Group SQL fixture '||i::text); end loop;
 for i in 1..8 loop
  insert into app_private.access_links(id,trip_id,participant_id,role,token_hash) values(pg_temp.gl(i),'00000000-0000-4000-8000-000000000001',case when i<8 then pg_temp.gp(i) else null end,case when i<8 then 'participant' else 'admin' end,pg_temp.gh(i));
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values('00000000-0000-4000-8000-000000000001',pg_temp.gl(i),pg_temp.gh(i),1,clock_timestamp()+interval '1 hour');
 end loop;
 perform app_api.mutate_payment(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','configure','mode','separate','expectedLedgerVersion',pg_temp.gs()->'ledgerVersion'));
end $$;
do $$ begin execute format('grant usage on schema %s to cusco_bff',pg_my_temp_schema()::regnamespace); end $$;
grant execute on function pg_temp.gp(integer),pg_temp.gl(integer),pg_temp.gh(integer),pg_temp.gs(integer),pg_temp.ge(integer,integer,text,text),pg_temp.gpay(integer,integer,text,text,integer),pg_temp.gdeny(uuid,integer) to cusco_bff;
set local role cusco_bff;

do $$

declare ab uuid; cd uuid; state jsonb; first_id uuid; second_id uuid; first_allocations jsonb; second_allocations jsonb;
begin
 ab:=pg_temp.ge(2,1,'100'); cd:=pg_temp.ge(4,3,'100');
 state:=pg_temp.gpay(1,4,'100'); first_id:=(state->'groupEvents'->0->>'id')::uuid; first_allocations:=state->'groupEvents'->0->'allocations';
 assert first_allocations='[]'::jsonb and jsonb_array_length(state->'groupCredits')=1,'a cross-component cash transfer may remain an explicit credit';
 assert jsonb_array_length(state->'reconciliationRequired')=0;
 state:=pg_temp.gpay(3,2,'100'); second_id:=(state->'groupEvents'->1->>'id')::uuid; second_allocations:=state->'groupEvents'->1->'allocations';
 assert jsonb_array_length(state->'groupCredits')=0 and (select sum((p->>'remainingMinor')::numeric) from jsonb_array_elements(state->'positions') p)=0,'second transfer closes cycle spanning both original components';
 state:=pg_temp.gdeny(first_id,4);
 assert state->'groupEvents'->0->'allocations'=first_allocations and state->'groupEvents'->1->'allocations'=second_allocations,'historical reviewed allocations are immutable';
 assert state->'groupEvents'->1->>'state'='confirmed' and state->'payments'->1->>'state'='confirmed','denial preserves subsequent real cash';
 assert jsonb_array_length(state->'groupCredits')=1 and state->'groupCredits'->0->>'eventId'=second_id::text;
 assert state->'groupCredits'->0->>'senderId'=pg_temp.gp(2)::text and state->'groupCredits'->0->>'receiverId'=pg_temp.gp(3)::text;
 assert (select sum((p->>'remainingMinor')::numeric) from jsonb_array_elements(state->'positions') p)=200;
 assert state->'groupApplications'='[]'::jsonb and state->'reconciliationRequired'='[]'::jsonb;
 state:=pg_temp.gpay(1,4,'100');
 assert state->'groupCredits'='[]'::jsonb and (select sum((p->>'remainingMinor')::numeric) from jsonb_array_elements(state->'positions') p)=0;
 assert state->'groupEvents'->1->'allocations'=second_allocations,'current replay never rewrites later history';
end
 $$;
set constraints all immediate;
rollback;

-- source-version freezing and explicit reassessment
begin;

create function pg_temp.gp(i integer) returns uuid language sql immutable as $$ select ('c7100000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.gl(i integer) returns uuid language sql immutable as $$ select ('c7200000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.gh(i integer) returns text language sql immutable as $$ select repeat('c'||i::text,32) $$;
create function pg_temp.gs(i integer default 8) returns jsonb language sql as $$ select app_api.payment_context(pg_temp.gh(i)) $$;
create function pg_temp.ge(p integer,d integer,n text,c text default 'PEN') returns uuid language plpgsql as $$ declare expense jsonb; begin
 expense:=app_api.mutate_expense(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','create','payerId',pg_temp.gp(p),'description','Group SQL synthetic fixture','spentOn','2026-01-01','amountMinor',n,'currency',c,'splits',jsonb_build_array(jsonb_build_object('participantId',pg_temp.gp(d),'amountMinor',n)))); return (expense->>'id')::uuid; end $$;
create function pg_temp.gpay(s integer,r integer,n text,c text default 'PEN',actor integer default 8) returns jsonb language sql as $$ select app_api.mutate_group_payment(pg_temp.gh(actor),gen_random_uuid(),jsonb_build_object('operation','group-settle','senderId',pg_temp.gp(s),'receiverId',pg_temp.gp(r),'currency',c,'amountMinor',n,'expectedLedgerVersion',pg_temp.gs(actor)->'ledgerVersion')) $$;
create function pg_temp.gdeny(id uuid,actor integer default 8) returns jsonb language plpgsql as $$ declare state jsonb; version integer; begin state:=pg_temp.gs(actor); select (e->>'version')::integer into version from jsonb_array_elements(state->'groupEvents') e where e->>'id'=id::text; return app_api.mutate_group_payment(pg_temp.gh(actor),gen_random_uuid(),jsonb_build_object('operation','group-deny','id',id,'expectedPaymentVersion',version,'expectedLedgerVersion',state->'ledgerVersion')); end $$;
do $$ begin
 for i in 1..7 loop insert into app_private.participants(id,trip_id,display_name) values(pg_temp.gp(i),'00000000-0000-4000-8000-000000000001','Group SQL fixture '||i::text); end loop;
 for i in 1..8 loop
  insert into app_private.access_links(id,trip_id,participant_id,role,token_hash) values(pg_temp.gl(i),'00000000-0000-4000-8000-000000000001',case when i<8 then pg_temp.gp(i) else null end,case when i<8 then 'participant' else 'admin' end,pg_temp.gh(i));
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values('00000000-0000-4000-8000-000000000001',pg_temp.gl(i),pg_temp.gh(i),1,clock_timestamp()+interval '1 hour');
 end loop;
 perform app_api.mutate_payment(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','configure','mode','separate','expectedLedgerVersion',pg_temp.gs()->'ledgerVersion'));
end $$;
do $$ begin execute format('grant usage on schema %s to cusco_bff',pg_my_temp_schema()::regnamespace); end $$;
grant execute on function pg_temp.gp(integer),pg_temp.gl(integer),pg_temp.gh(integer),pg_temp.gs(integer),pg_temp.ge(integer,integer,text,text),pg_temp.gpay(integer,integer,text,text,integer),pg_temp.gdeny(uuid,integer) to cusco_bff;
set local role cusco_bff;

do $$

declare ab uuid; bc uuid; state jsonb; original_event jsonb; changed jsonb;
begin
 ab:=pg_temp.ge(2,1,'100'); bc:=pg_temp.ge(3,2,'100'); state:=pg_temp.gpay(1,3,'100'); original_event:=state->'groupEvents'->0;
 changed:=app_api.mutate_expense(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','update','id',ab,'expectedVersion',1,'payerId',pg_temp.gp(2),'description','Group source version two','spentOn','2026-01-01','amountMinor','150','currency','PEN','splits',jsonb_build_array(jsonb_build_object('participantId',pg_temp.gp(1),'amountMinor','150'))));
 state:=pg_temp.gs();
 assert state->'groupEvents'->0=original_event,'source edit preserves reviewed history';
 assert state->'groupApplications'='[]'::jsonb and jsonb_array_length(state->'groupCredits')=1,'old source v1 cannot silently cover v2';
 assert (select p->>'remainingMinor' from jsonb_array_elements(state->'positions') p where p->>'expenseId'=ab::text)='150';
 assert state->'reconciliationRequired'='[]'::jsonb;
 state:=pg_temp.gpay(1,2,'50');
 assert state->'groupCredits'='[]'::jsonb and (select sum((p->>'remainingMinor')::numeric) from jsonb_array_elements(state->'positions') p)=0,'new reviewed event can apply changed sources';
 assert not exists(select 1 from jsonb_array_elements(state->'groupApplications') p where p->>'eventId'=original_event->>'id');
 assert exists(select 1 from jsonb_array_elements(state->'groupEvents'->1->'sources') p where p->>'expenseId'=ab::text and p->>'version'='2');
end
 $$;
set constraints all immediate;
rollback;

-- credit-only graph and reviewed pair amount compatibility
begin;

create function pg_temp.gp(i integer) returns uuid language sql immutable as $$ select ('c7100000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.gl(i integer) returns uuid language sql immutable as $$ select ('c7200000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.gh(i integer) returns text language sql immutable as $$ select repeat('c'||i::text,32) $$;
create function pg_temp.gs(i integer default 8) returns jsonb language sql as $$ select app_api.payment_context(pg_temp.gh(i)) $$;
create function pg_temp.ge(p integer,d integer,n text,c text default 'PEN') returns uuid language plpgsql as $$ declare expense jsonb; begin
 expense:=app_api.mutate_expense(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','create','payerId',pg_temp.gp(p),'description','Group SQL synthetic fixture','spentOn','2026-01-01','amountMinor',n,'currency',c,'splits',jsonb_build_array(jsonb_build_object('participantId',pg_temp.gp(d),'amountMinor',n)))); return (expense->>'id')::uuid; end $$;
create function pg_temp.gpay(s integer,r integer,n text,c text default 'PEN',actor integer default 8) returns jsonb language sql as $$ select app_api.mutate_group_payment(pg_temp.gh(actor),gen_random_uuid(),jsonb_build_object('operation','group-settle','senderId',pg_temp.gp(s),'receiverId',pg_temp.gp(r),'currency',c,'amountMinor',n,'expectedLedgerVersion',pg_temp.gs(actor)->'ledgerVersion')) $$;
create function pg_temp.gdeny(id uuid,actor integer default 8) returns jsonb language plpgsql as $$ declare state jsonb; version integer; begin state:=pg_temp.gs(actor); select (e->>'version')::integer into version from jsonb_array_elements(state->'groupEvents') e where e->>'id'=id::text; return app_api.mutate_group_payment(pg_temp.gh(actor),gen_random_uuid(),jsonb_build_object('operation','group-deny','id',id,'expectedPaymentVersion',version,'expectedLedgerVersion',state->'ledgerVersion')); end $$;
do $$ begin
 for i in 1..7 loop insert into app_private.participants(id,trip_id,display_name) values(pg_temp.gp(i),'00000000-0000-4000-8000-000000000001','Group SQL fixture '||i::text); end loop;
 for i in 1..8 loop
  insert into app_private.access_links(id,trip_id,participant_id,role,token_hash) values(pg_temp.gl(i),'00000000-0000-4000-8000-000000000001',case when i<8 then pg_temp.gp(i) else null end,case when i<8 then 'participant' else 'admin' end,pg_temp.gh(i));
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values('00000000-0000-4000-8000-000000000001',pg_temp.gl(i),pg_temp.gh(i),1,clock_timestamp()+interval '1 hour');
 end loop;
 perform app_api.mutate_payment(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','configure','mode','separate','expectedLedgerVersion',pg_temp.gs()->'ledgerVersion'));
end $$;
do $$ begin execute format('grant usage on schema %s to cusco_bff',pg_my_temp_schema()::regnamespace); end $$;
grant execute on function pg_temp.gp(integer),pg_temp.gl(integer),pg_temp.gh(integer),pg_temp.gs(integer),pg_temp.ge(integer,integer,text,text),pg_temp.gpay(integer,integer,text,text,integer),pg_temp.gdeny(uuid,integer) to cusco_bff;
set local role cusco_bff;

do $$

declare ab uuid; bc uuid; ac uuid; state jsonb; original_event uuid; command jsonb; refused boolean;
begin
 ab:=pg_temp.ge(2,1,'100'); bc:=pg_temp.ge(3,2,'100'); state:=pg_temp.gpay(1,3,'100'); original_event:=(state->'groupEvents'->0->>'id')::uuid;
 perform app_api.mutate_expense(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','void','id',ab,'expectedVersion',1));
 perform app_api.mutate_expense(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','void','id',bc,'expectedVersion',1));
 state:=pg_temp.gs(); assert state->'positions'='[]'::jsonb and jsonb_array_length(state->'groupCredits')=1;
 state:=pg_temp.gpay(3,1,'100');
 assert state->'groupEvents'->1->'sources'='[]'::jsonb and state->'groupEvents'->1->'allocations'='[]'::jsonb and state->'groupCredits'='[]'::jsonb,'refund cash can close a graph containing only cash credits';
 state:=pg_temp.gdeny(original_event,3);
 assert state->'payments'->1->>'state'='confirmed' and jsonb_array_length(state->'groupCredits')=1,'denial retains a later real refund as explicit opposite credit';
 -- The remaining credit is now A -> C100. Add C -> A20 and settle the pair net80.
 ac:=pg_temp.ge(1,3,'20'); state:=pg_temp.gs();
 command:=jsonb_build_object('operation','settle','participantId',pg_temp.gp(3),'counterpartyId',pg_temp.gp(1),'currency','PEN','kind','net','expectedLedgerVersion',state->'ledgerVersion');
 refused:=false; begin perform app_api.mutate_bilateral_payment(pg_temp.gh(3),gen_random_uuid(),command); exception when object_not_in_prerequisite_state then refused:=true; end; assert refused,'legacy net client cannot unknowingly ignore group credits';
 refused:=false; begin perform app_api.mutate_bilateral_payment(pg_temp.gh(3),gen_random_uuid(),command||'{"expectedAmountMinor":"79"}'); exception when serialization_failure then refused:=true; end; assert refused,'server cannot execute cash different from reviewed pair amount';
 state:=app_api.mutate_bilateral_payment(pg_temp.gh(3),gen_random_uuid(),command||'{"expectedAmountMinor":"80"}');
 assert state->'groupEvents'->2->>'kind'='pair' and state->'groupEvents'->2->>'amountMinor'='80';
 assert state->'groupEvents'->2->>'senderId'=pg_temp.gp(1)::text and state->'groupEvents'->2->>'receiverId'=pg_temp.gp(3)::text;
 assert state->'groupCredits'='[]'::jsonb and (select sum((p->>'remainingMinor')::numeric) from jsonb_array_elements(state->'positions') p)=0;
end
 $$;
set constraints all immediate;
rollback;

-- independent zero-cash cycles, consent and configuration lock
begin;

create function pg_temp.gp(i integer) returns uuid language sql immutable as $$ select ('c7100000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.gl(i integer) returns uuid language sql immutable as $$ select ('c7200000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.gh(i integer) returns text language sql immutable as $$ select repeat('c'||i::text,32) $$;
create function pg_temp.gs(i integer default 8) returns jsonb language sql as $$ select app_api.payment_context(pg_temp.gh(i)) $$;
create function pg_temp.ge(p integer,d integer,n text,c text default 'PEN') returns uuid language plpgsql as $$ declare expense jsonb; begin
 expense:=app_api.mutate_expense(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','create','payerId',pg_temp.gp(p),'description','Group SQL synthetic fixture','spentOn','2026-01-01','amountMinor',n,'currency',c,'splits',jsonb_build_array(jsonb_build_object('participantId',pg_temp.gp(d),'amountMinor',n)))); return (expense->>'id')::uuid; end $$;
create function pg_temp.gpay(s integer,r integer,n text,c text default 'PEN',actor integer default 8) returns jsonb language sql as $$ select app_api.mutate_group_payment(pg_temp.gh(actor),gen_random_uuid(),jsonb_build_object('operation','group-settle','senderId',pg_temp.gp(s),'receiverId',pg_temp.gp(r),'currency',c,'amountMinor',n,'expectedLedgerVersion',pg_temp.gs(actor)->'ledgerVersion')) $$;
create function pg_temp.gdeny(id uuid,actor integer default 8) returns jsonb language plpgsql as $$ declare state jsonb; version integer; begin state:=pg_temp.gs(actor); select (e->>'version')::integer into version from jsonb_array_elements(state->'groupEvents') e where e->>'id'=id::text; return app_api.mutate_group_payment(pg_temp.gh(actor),gen_random_uuid(),jsonb_build_object('operation','group-deny','id',id,'expectedPaymentVersion',version,'expectedLedgerVersion',state->'ledgerVersion')); end $$;
do $$ begin
 for i in 1..7 loop insert into app_private.participants(id,trip_id,display_name) values(pg_temp.gp(i),'00000000-0000-4000-8000-000000000001','Group SQL fixture '||i::text); end loop;
 for i in 1..8 loop
  insert into app_private.access_links(id,trip_id,participant_id,role,token_hash) values(pg_temp.gl(i),'00000000-0000-4000-8000-000000000001',case when i<8 then pg_temp.gp(i) else null end,case when i<8 then 'participant' else 'admin' end,pg_temp.gh(i));
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values('00000000-0000-4000-8000-000000000001',pg_temp.gl(i),pg_temp.gh(i),1,clock_timestamp()+interval '1 hour');
 end loop;
 perform app_api.mutate_payment(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','configure','mode','separate','expectedLedgerVersion',pg_temp.gs()->'ledgerVersion'));
end $$;
do $$ begin execute format('grant usage on schema %s to cusco_bff',pg_my_temp_schema()::regnamespace); end $$;
grant execute on function pg_temp.gp(integer),pg_temp.gl(integer),pg_temp.gh(integer),pg_temp.gs(integer),pg_temp.ge(integer,integer,text,text),pg_temp.gpay(integer,integer,text,text,integer),pg_temp.gdeny(uuid,integer) to cusco_bff;
set local role cusco_bff;

do $$

declare state jsonb; cmd jsonb; event jsonb; refused boolean;
begin
 perform pg_temp.ge(2,1,'100'); perform pg_temp.ge(3,2,'100'); perform pg_temp.ge(1,3,'100');
 perform pg_temp.ge(5,4,'70'); perform pg_temp.ge(6,5,'70'); perform pg_temp.ge(4,6,'70');
 state:=pg_temp.gs();
 assert jsonb_array_length(state->'groupCycles')=2 and not exists(select 1 from jsonb_array_elements(state->'groupCycles') c where jsonb_array_length(c->'participantIds')<>3),'independent cycles do not become a fabricated six-person cycle';
 cmd:=jsonb_build_object('operation','group-consolidate','currency','PEN','expectedLedgerVersion',state->'ledgerVersion');
 refused:=false; begin perform app_api.mutate_group_payment(pg_temp.gh(7),gen_random_uuid(),cmd); exception when serialization_failure then refused:=true; end; assert refused,'unrelated participant cannot close other peoples zero-cash cycles';
 state:=app_api.mutate_group_payment(pg_temp.gh(1),gen_random_uuid(),cmd); event:=state->'groupEvents'->0;
 assert event->>'amountMinor'='0' and event->'paymentId'='null'::jsonb and state->'payments'='[]'::jsonb,'zero-cash consolidation never invents a zero payment';
 assert jsonb_array_length(event->'involvedParticipants')=3 and not(event->'involvedParticipants' @> jsonb_build_array(pg_temp.gp(4)));
 assert (select sum((p->>'remainingMinor')::numeric) from jsonb_array_elements(state->'positions') p where p->>'senderId' in (pg_temp.gp(1)::text,pg_temp.gp(2)::text,pg_temp.gp(3)::text))=0;
 assert (select sum((p->>'remainingMinor')::numeric) from jsonb_array_elements(state->'positions') p where p->>'senderId' in (pg_temp.gp(4)::text,pg_temp.gp(5)::text,pg_temp.gp(6)::text))=210,'actor cannot silently close the other cycle';
 refused:=false; begin perform app_api.mutate_payment(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','configure','mode','consolidated','rateNumerator','3','rateDenominator','1','expectedLedgerVersion',state->'ledgerVersion')); exception when object_not_in_prerequisite_state then refused:=true; end; assert refused,'non-cash group effects lock mode/rate';
 refused:=false; begin perform pg_temp.gdeny((event->>'id')::uuid,4); exception when insufficient_privilege then refused:=true; end; assert refused,'unrelated member cannot reverse another zero-cash cycle';
 state:=pg_temp.gdeny((event->>'id')::uuid,2);
 cmd:=jsonb_build_object('operation','group-consolidate','currency','PEN','expectedLedgerVersion',state->'ledgerVersion');
 state:=app_api.mutate_group_payment(pg_temp.gh(8),gen_random_uuid(),cmd);
 assert jsonb_array_length(state->'groupEvents'->1->'involvedParticipants')=6 and state->'payments'='[]'::jsonb;
 assert (select sum((p->>'remainingMinor')::numeric) from jsonb_array_elements(state->'positions') p)=0;
end
 $$;
set constraints all immediate;
rollback;

-- pending reservations block only their currency
begin;

create function pg_temp.gp(i integer) returns uuid language sql immutable as $$ select ('c7100000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.gl(i integer) returns uuid language sql immutable as $$ select ('c7200000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.gh(i integer) returns text language sql immutable as $$ select repeat('c'||i::text,32) $$;
create function pg_temp.gs(i integer default 8) returns jsonb language sql as $$ select app_api.payment_context(pg_temp.gh(i)) $$;
create function pg_temp.ge(p integer,d integer,n text,c text default 'PEN') returns uuid language plpgsql as $$ declare expense jsonb; begin
 expense:=app_api.mutate_expense(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','create','payerId',pg_temp.gp(p),'description','Group SQL synthetic fixture','spentOn','2026-01-01','amountMinor',n,'currency',c,'splits',jsonb_build_array(jsonb_build_object('participantId',pg_temp.gp(d),'amountMinor',n)))); return (expense->>'id')::uuid; end $$;
create function pg_temp.gpay(s integer,r integer,n text,c text default 'PEN',actor integer default 8) returns jsonb language sql as $$ select app_api.mutate_group_payment(pg_temp.gh(actor),gen_random_uuid(),jsonb_build_object('operation','group-settle','senderId',pg_temp.gp(s),'receiverId',pg_temp.gp(r),'currency',c,'amountMinor',n,'expectedLedgerVersion',pg_temp.gs(actor)->'ledgerVersion')) $$;
create function pg_temp.gdeny(id uuid,actor integer default 8) returns jsonb language plpgsql as $$ declare state jsonb; version integer; begin state:=pg_temp.gs(actor); select (e->>'version')::integer into version from jsonb_array_elements(state->'groupEvents') e where e->>'id'=id::text; return app_api.mutate_group_payment(pg_temp.gh(actor),gen_random_uuid(),jsonb_build_object('operation','group-deny','id',id,'expectedPaymentVersion',version,'expectedLedgerVersion',state->'ledgerVersion')); end $$;
do $$ begin
 for i in 1..7 loop insert into app_private.participants(id,trip_id,display_name) values(pg_temp.gp(i),'00000000-0000-4000-8000-000000000001','Group SQL fixture '||i::text); end loop;
 for i in 1..8 loop
  insert into app_private.access_links(id,trip_id,participant_id,role,token_hash) values(pg_temp.gl(i),'00000000-0000-4000-8000-000000000001',case when i<8 then pg_temp.gp(i) else null end,case when i<8 then 'participant' else 'admin' end,pg_temp.gh(i));
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values('00000000-0000-4000-8000-000000000001',pg_temp.gl(i),pg_temp.gh(i),1,clock_timestamp()+interval '1 hour');
 end loop;
 perform app_api.mutate_payment(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','configure','mode','separate','expectedLedgerVersion',pg_temp.gs()->'ledgerVersion'));
end $$;
do $$ begin execute format('grant usage on schema %s to cusco_bff',pg_my_temp_schema()::regnamespace); end $$;
grant execute on function pg_temp.gp(integer),pg_temp.gl(integer),pg_temp.gh(integer),pg_temp.gs(integer),pg_temp.ge(integer,integer,text,text),pg_temp.gpay(integer,integer,text,text,integer),pg_temp.gdeny(uuid,integer) to cusco_bff;
set local role cusco_bff;

do $$

declare ab uuid; state jsonb; pending uuid; command jsonb; refused boolean;
begin
 ab:=pg_temp.ge(2,1,'100'); perform pg_temp.ge(3,2,'100'); perform pg_temp.ge(3,1,'30','USD'); state:=pg_temp.gs();
 state:=app_api.mutate_payment(pg_temp.gh(1),gen_random_uuid(),jsonb_build_object('operation','register','senderId',pg_temp.gp(1),'receiverId',pg_temp.gp(2),'currency','PEN','amountMinor','10','expenseIds',jsonb_build_array(ab),'expectedLedgerVersion',state->'ledgerVersion')); pending:=(state->'payments'->0->>'id')::uuid;
 refused:=false; begin perform pg_temp.gpay(1,3,'100'); exception when serialization_failure then refused:=true; end; assert refused,'pending reservation prevents double group collection';
 state:=pg_temp.gpay(1,3,'30','USD'); assert state->'groupEvents'->0->>'currency'='USD';
 state:=app_api.mutate_payment(pg_temp.gh(2),gen_random_uuid(),jsonb_build_object('operation','reject','id',pending,'expectedPaymentVersion',1,'expectedLedgerVersion',state->'ledgerVersion'));
 state:=pg_temp.gpay(1,3,'100'); assert state->'groupEvents'->1->>'currency'='PEN';
end
 $$;
set constraints all immediate;
rollback;

-- Configured conversion and exact smallest-unit allocation.
begin;
create function pg_temp.gp(i integer) returns uuid language sql immutable as $$ select ('c7100000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.gl(i integer) returns uuid language sql immutable as $$ select ('c7200000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.gh(i integer) returns text language sql immutable as $$ select repeat('c'||i::text,32) $$;
create function pg_temp.gs(i integer default 8) returns jsonb language sql as $$ select app_api.payment_context(pg_temp.gh(i)) $$;
create function pg_temp.ge(p integer,d integer,n text,c text default 'PEN') returns uuid language plpgsql as $$ declare expense jsonb; begin
 expense:=app_api.mutate_expense(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','create','payerId',pg_temp.gp(p),'description','Group SQL synthetic fixture','spentOn','2026-01-01','amountMinor',n,'currency',c,'splits',jsonb_build_array(jsonb_build_object('participantId',pg_temp.gp(d),'amountMinor',n)))); return (expense->>'id')::uuid; end $$;
create function pg_temp.gpay(s integer,r integer,n text,c text default 'PEN',actor integer default 8) returns jsonb language sql as $$ select app_api.mutate_group_payment(pg_temp.gh(actor),gen_random_uuid(),jsonb_build_object('operation','group-settle','senderId',pg_temp.gp(s),'receiverId',pg_temp.gp(r),'currency',c,'amountMinor',n,'expectedLedgerVersion',pg_temp.gs(actor)->'ledgerVersion')) $$;
create function pg_temp.gdeny(id uuid,actor integer default 8) returns jsonb language plpgsql as $$ declare state jsonb; version integer; begin state:=pg_temp.gs(actor); select (e->>'version')::integer into version from jsonb_array_elements(state->'groupEvents') e where e->>'id'=id::text; return app_api.mutate_group_payment(pg_temp.gh(actor),gen_random_uuid(),jsonb_build_object('operation','group-deny','id',id,'expectedPaymentVersion',version,'expectedLedgerVersion',state->'ledgerVersion')); end $$;
do $$ begin
 for i in 1..7 loop insert into app_private.participants(id,trip_id,display_name) values(pg_temp.gp(i),'00000000-0000-4000-8000-000000000001','Group SQL fixture '||i::text); end loop;
 for i in 1..8 loop
  insert into app_private.access_links(id,trip_id,participant_id,role,token_hash) values(pg_temp.gl(i),'00000000-0000-4000-8000-000000000001',case when i<8 then pg_temp.gp(i) else null end,case when i<8 then 'participant' else 'admin' end,pg_temp.gh(i));
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values('00000000-0000-4000-8000-000000000001',pg_temp.gl(i),pg_temp.gh(i),1,clock_timestamp()+interval '1 hour');
 end loop;
 perform app_api.mutate_payment(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','configure','mode','separate','expectedLedgerVersion',pg_temp.gs()->'ledgerVersion'));
end $$;
do $$ begin execute format('grant usage on schema %s to cusco_bff',pg_my_temp_schema()::regnamespace); end $$;
grant execute on function pg_temp.gp(integer),pg_temp.gl(integer),pg_temp.gh(integer),pg_temp.gs(integer),pg_temp.ge(integer,integer,text,text),pg_temp.gpay(integer,integer,text,text,integer),pg_temp.gdeny(uuid,integer) to cusco_bff;
set local role cusco_bff;

do $$
declare state jsonb; source jsonb; refused boolean;
begin
 state:=pg_temp.gs();
 state:=app_api.mutate_payment(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','configure','mode','consolidated','rateNumerator','1','rateDenominator','2','expectedLedgerVersion',state->'ledgerVersion'));
 source:=app_api.mutate_expense(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','create','payerId',pg_temp.gp(3),'description','Exact converted group source','spentOn','2026-01-01','amountMinor','5','currency','USD','splits',jsonb_build_array(jsonb_build_object('participantId',pg_temp.gp(1),'amountMinor','2'),jsonb_build_object('participantId',pg_temp.gp(2),'amountMinor','3'))));
 state:=pg_temp.gs();
 assert (select p->>'amountMinor' from jsonb_array_elements(state->'positions') p where p->>'senderId'=pg_temp.gp(1)::text)='1';
 assert (select p->>'amountMinor' from jsonb_array_elements(state->'positions') p where p->>'senderId'=pg_temp.gp(2)::text)='2','largest remainders preserve converted total exactly';
 refused:=false; begin perform pg_temp.gpay(1,3,'1','USD'); exception when invalid_parameter_value then refused:=true; end; assert refused,'consolidated book accepts only PEN group cash';
 state:=pg_temp.gpay(1,3,'1','PEN'); state:=pg_temp.gpay(2,3,'2','PEN');
 assert (select sum((p->>'remainingMinor')::numeric) from jsonb_array_elements(state->'positions') p)=0 and state->'groupCredits'='[]'::jsonb;
 assert state->'expenses'->0->>'currency'='USD' and state->'expenses'->0->>'amountMinor'='5','historical source stays in original currency';
 assert not exists(select 1 from jsonb_array_elements(state->'groupEvents') e where e->>'currency'<>'PEN');
 refused:=false; begin perform app_api.mutate_payment(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','configure','mode','consolidated','rateNumerator','1','rateDenominator','3','expectedLedgerVersion',state->'ledgerVersion')); exception when object_not_in_prerequisite_state then refused:=true; end; assert refused,'group cash locks agreed conversion';
end $$;
set constraints all immediate;
rollback;

-- A receiver cannot silently close an unrelated zero-cash cycle
begin;

create function pg_temp.gp(i integer) returns uuid language sql immutable as $$ select ('c7100000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.gl(i integer) returns uuid language sql immutable as $$ select ('c7200000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.gh(i integer) returns text language sql immutable as $$ select repeat('c'||i::text,32) $$;
create function pg_temp.gs(i integer default 8) returns jsonb language sql as $$ select app_api.payment_context(pg_temp.gh(i)) $$;
create function pg_temp.ge(p integer,d integer,n text,c text default 'PEN') returns uuid language plpgsql as $$ declare expense jsonb; begin
 expense:=app_api.mutate_expense(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','create','payerId',pg_temp.gp(p),'description','Group SQL synthetic fixture','spentOn','2026-01-01','amountMinor',n,'currency',c,'splits',jsonb_build_array(jsonb_build_object('participantId',pg_temp.gp(d),'amountMinor',n)))); return (expense->>'id')::uuid; end $$;
create function pg_temp.gpay(s integer,r integer,n text,c text default 'PEN',actor integer default 8) returns jsonb language sql as $$ select app_api.mutate_group_payment(pg_temp.gh(actor),gen_random_uuid(),jsonb_build_object('operation','group-settle','senderId',pg_temp.gp(s),'receiverId',pg_temp.gp(r),'currency',c,'amountMinor',n,'expectedLedgerVersion',pg_temp.gs(actor)->'ledgerVersion')) $$;
create function pg_temp.gdeny(id uuid,actor integer default 8) returns jsonb language plpgsql as $$ declare state jsonb; version integer; begin state:=pg_temp.gs(actor); select (e->>'version')::integer into version from jsonb_array_elements(state->'groupEvents') e where e->>'id'=id::text; return app_api.mutate_group_payment(pg_temp.gh(actor),gen_random_uuid(),jsonb_build_object('operation','group-deny','id',id,'expectedPaymentVersion',version,'expectedLedgerVersion',state->'ledgerVersion')); end $$;
do $$ begin
 for i in 1..7 loop insert into app_private.participants(id,trip_id,display_name) values(pg_temp.gp(i),'00000000-0000-4000-8000-000000000001','Group SQL fixture '||i::text); end loop;
 for i in 1..8 loop
  insert into app_private.access_links(id,trip_id,participant_id,role,token_hash) values(pg_temp.gl(i),'00000000-0000-4000-8000-000000000001',case when i<8 then pg_temp.gp(i) else null end,case when i<8 then 'participant' else 'admin' end,pg_temp.gh(i));
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values('00000000-0000-4000-8000-000000000001',pg_temp.gl(i),pg_temp.gh(i),1,clock_timestamp()+interval '1 hour');
 end loop;
 perform app_api.mutate_payment(pg_temp.gh(8),gen_random_uuid(),jsonb_build_object('operation','configure','mode','separate','expectedLedgerVersion',pg_temp.gs()->'ledgerVersion'));
end $$;
do $$ begin execute format('grant usage on schema %s to cusco_bff',pg_my_temp_schema()::regnamespace); end $$;
grant execute on function pg_temp.gp(integer),pg_temp.gl(integer),pg_temp.gh(integer),pg_temp.gs(integer),pg_temp.ge(integer,integer,text,text),pg_temp.gpay(integer,integer,text,text,integer),pg_temp.gdeny(uuid,integer) to cusco_bff;
set local role cusco_bff;

do $$
declare ad uuid; ab uuid; bc uuid; ca uuid; state jsonb; cash_id uuid; zero_id uuid; refused boolean;
begin
 ad:=pg_temp.ge(4,1,'100');
 ab:=pg_temp.ge(2,1,'30'); bc:=pg_temp.ge(3,2,'30'); ca:=pg_temp.ge(1,3,'30');
 state:=pg_temp.gpay(1,4,'100','PEN',4);
 cash_id:=(state->'groupEvents'->0->>'id')::uuid;
 assert jsonb_array_length(state->'groupApplications')=1,'receiver records only the cash-related claim';
 assert (select p->>'remainingMinor' from jsonb_array_elements(state->'positions') p where p->>'expenseId'=ad::text)='0';
 assert (select sum((p->>'remainingMinor')::numeric) from jsonb_array_elements(state->'positions') p where p->>'expenseId' in (ab::text,bc::text,ca::text))=90,'cash receiver does not consent to another participants cycle';
 assert jsonb_array_length(state->'groupEvents'->0->'involvedParticipants')=2;
 refused:=false;
 begin perform app_api.mutate_group_payment(pg_temp.gh(4),gen_random_uuid(),jsonb_build_object('operation','group-consolidate','currency','PEN','expectedLedgerVersion',state->'ledgerVersion'));
 exception when serialization_failure then refused:=true; end;
 assert refused,'unrelated receiver cannot explicitly close the zero-cash cycle either';
 state:=app_api.mutate_group_payment(pg_temp.gh(2),gen_random_uuid(),jsonb_build_object('operation','group-consolidate','currency','PEN','expectedLedgerVersion',pg_temp.gs(2)->'ledgerVersion'));
 zero_id:=(state->'groupEvents'->1->>'id')::uuid;
 assert state->'groupEvents'->1->>'amountMinor'='0' and jsonb_array_length(state->'groupEvents'->1->'involvedParticipants')=3;
 assert (select sum((p->>'remainingMinor')::numeric) from jsonb_array_elements(state->'positions') p)=0;
 state:=pg_temp.gdeny(cash_id,4);
 assert (select p->>'remainingMinor' from jsonb_array_elements(state->'positions') p where p->>'expenseId'=ad::text)='100';
 assert (select sum((p->>'remainingMinor')::numeric) from jsonb_array_elements(state->'positions') p where p->>'expenseId' in (ab::text,bc::text,ca::text))=0,'denying cash preserves the separately authorized zero-cash consolidation';
 assert exists(select 1 from jsonb_array_elements(state->'groupEvents') e where e->>'id'=zero_id::text and e->>'state'='confirmed');
end $$;
set constraints all immediate;
rollback;
