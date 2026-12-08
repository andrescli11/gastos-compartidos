\set ON_ERROR_STOP on
-- Synthetic envelope strings test database contracts, not AES correctness.
-- Everything rolls back; no real PIN, pepper, key or plaintext is present.
begin;
insert into app_private.participants(id,trip_id,display_name) values
 ('e1000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','PIN copy fixture');
insert into app_private.access_links(id,trip_id,participant_id,role,token_hash) values
 ('e2000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000001','participant',repeat('a',64)),
 ('e2000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001',null,'admin',repeat('b',64));
insert into app_private.pin_credentials(link_id,verifier) values
 ('e2000000-0000-4000-8000-000000000001','scrypt1$'||repeat('A',22)||'$'||repeat('A',86)),
 ('e2000000-0000-4000-8000-000000000002','scrypt1$'||repeat('A',22)||'$'||repeat('A',86));
insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values
 ('00000000-0000-4000-8000-000000000001','e2000000-0000-4000-8000-000000000001',repeat('a',64),1,now()+interval '1 hour'),
 ('00000000-0000-4000-8000-000000000001','e2000000-0000-4000-8000-000000000002',repeat('b',64),1,now()+interval '1 hour');
do $$
declare
 participant uuid:='e2000000-0000-4000-8000-000000000001';
 admin uuid:='e2000000-0000-4000-8000-000000000002';
 first_hash text:='scrypt1$'||repeat('A',22)||'$'||repeat('A',86);
 second_hash text:='scrypt1$'||repeat('B',22)||'$'||repeat('C',86);
 first_copy text:='gcm1$'||repeat('A',16)||'$AAAA$'||repeat('A',22);
 second_copy text:='gcm1$'||repeat('B',16)||'$BBBB$'||repeat('B',22);
 third_copy text:='gcm1$'||repeat('C',16)||'$CCCC$'||repeat('C',22);
 management_key uuid:=gen_random_uuid(); state jsonb; previous jsonb; exported jsonb; failed boolean;
begin
 set local role cusco_bff;
 failed:=false;
 begin perform app_api.export_pin_credentials(repeat('a',64)); exception when insufficient_privilege then failed:=true; end;
 assert failed,'participant cannot export PINs';
 failed:=false;
 begin perform app_api.manage_pin_with_copy(repeat('a',64),management_key,participant,1,'set',second_hash,first_copy); exception when insufficient_privilege then failed:=true; end;
 assert failed,'participant cannot replace copies or PINs';
 exported:=app_api.export_pin_credentials(repeat('b',64));
 assert jsonb_array_length(exported)=2,'all enabled accounts remain visible when copies are missing';
 assert (select count(*) from jsonb_array_elements(exported) item where item->'encryptedPin'='null'::jsonb)=2,'missing copies are explicit null';
 state:=app_api.list_pin_users(repeat('b',64));
 assert not exists(select 1 from jsonb_array_elements(state) item where item ? 'verifier' or item ? 'encryptedPin'),'management directory does not expose credentials';
 assert not exists(select 1 from jsonb_array_elements(state) item where (item->>'hasExportCopy')::boolean),'existing PINs start without a copy';

 -- Login captures the verified current PIN's encrypted copy without resetting
 -- the credential, invalidating existing sessions or changing the link URL.
 perform app_api.exchange_pin_with_copy(participant,1,1,first_hash,repeat('c',64),first_copy);
 assert app_api.session_context(repeat('a',64))->>'role'='participant','capture does not reset existing sessions';
 assert app_api.session_context(repeat('c',64))->>'role'='participant';
 perform app_api.exchange_pin_with_copy(participant,1,1,first_hash,repeat('d',64),second_copy);
 exported:=app_api.export_pin_credentials(repeat('b',64));
 assert exists(select 1 from jsonb_array_elements(exported) item where item->>'id'=participant::text and item->>'encryptedPin'=first_copy and item->>'version'='1'),'second login never replaces a stored copy with randomized ciphertext';
 state:=app_api.list_pin_users(repeat('b',64));
 assert exists(select 1 from jsonb_array_elements(state) item where item->>'id'=participant::text and (item->>'hasExportCopy')::boolean),'directory reports captured copy';

 -- New resets persist the new encrypted copy in the same transaction. A retry
 -- regenerating its encryption nonce replays, keeping the first stored copy.
 state:=app_api.manage_pin_with_copy(repeat('b',64),management_key,participant,1,'set',second_hash,second_copy);
 assert state->>'ownSessionRevoked'='false';
 previous:=app_api.manage_pin_with_copy(repeat('b',64),management_key,participant,1,'set',second_hash,third_copy);
 assert previous=state,'random ciphertext is excluded from management idempotency';
 exported:=app_api.export_pin_credentials(repeat('b',64));
 assert exists(select 1 from jsonb_array_elements(exported) item where item->>'id'=participant::text and item->>'encryptedPin'=second_copy and item->>'version'='2');
 failed:=false;
 begin perform app_api.manage_pin_with_copy(repeat('b',64),management_key,participant,1,'set',first_hash,third_copy); exception when unique_violation then failed:=true; end;
 assert failed,'changing verifier on retry remains a conflict';
 failed:=false;
 begin perform app_api.session_context(repeat('c',64)); exception when invalid_authorization_specification then failed:=true; end;
 assert failed,'new reset still revokes previous sessions';

 -- Legacy set always drops the old encrypted copy, even with same hash formats.
 perform app_api.manage_pin(repeat('b',64),gen_random_uuid(),participant,2,'set',first_hash);
 exported:=app_api.export_pin_credentials(repeat('b',64));
 assert exists(select 1 from jsonb_array_elements(exported) item where item->>'id'=participant::text and item->'encryptedPin'='null'::jsonb and item->>'version'='3'),'legacy set cannot leave a stale copy';
 perform app_api.manage_pin_with_copy(repeat('b',64),management_key,participant,1,'set',second_hash,second_copy);
 exported:=app_api.export_pin_credentials(repeat('b',64));
 assert exists(select 1 from jsonb_array_elements(exported) item where item->>'id'=participant::text and item->'encryptedPin'='null'::jsonb and item->>'version'='3'),'an older idempotent reset replay cannot fill the current version with a stale copy';
 failed:=false;
 begin perform app_api.exchange_pin_with_copy(participant,2,2,second_hash,repeat('f',64),second_copy); exception when invalid_authorization_specification then failed:=true; end;
 assert failed,'a verification from before reset cannot install a stale copy';
 failed:=false;
 begin perform app_api.exchange_pin_with_copy(participant,3,3,second_hash,repeat('f',64),second_copy); exception when invalid_authorization_specification then failed:=true; end;
 assert failed,'wrong current verifier cannot install a copy or session';
 perform app_api.exchange_pin_with_copy(participant,3,3,first_hash,repeat('f',64),third_copy);
 perform app_api.manage_pin(repeat('b',64),gen_random_uuid(),participant,3,'disable',null);
 assert not exists(select 1 from jsonb_array_elements(app_api.export_pin_credentials(repeat('b',64))) item where item->>'id'=participant::text),'disabled PIN never exports';
 state:=app_api.list_pin_users(repeat('b',64));
 assert exists(select 1 from jsonb_array_elements(state) item where item->>'id'=participant::text and not (item->>'hasExportCopy')::boolean and not (item->>'pinEnabled')::boolean);
 reset role;
 assert (select encrypted_pin is null from app_private.pin_credentials where link_id=participant),'legacy disable clears copy';
 set local role cusco_bff;
 perform app_api.manage_pin_with_copy(repeat('b',64),gen_random_uuid(),participant,4,'set',second_hash,first_copy);

 -- The administrator can set their own PIN and copy atomically despite the
 -- existing function invalidating the administering session during that call.
 state:=app_api.manage_pin_with_copy(repeat('b',64),gen_random_uuid(),admin,1,'set',second_hash,second_copy);
 assert state->>'ownSessionRevoked'='true';
 failed:=false;
 begin perform app_api.list_pin_users(repeat('b',64)); exception when invalid_authorization_specification then failed:=true; end;
 assert failed;
 perform app_api.exchange_pin_with_copy(admin,2,2,second_hash,repeat('e',64),third_copy);
 exported:=app_api.export_pin_credentials(repeat('e',64));
 assert exists(select 1 from jsonb_array_elements(exported) item where item->>'id'=admin::text and item->>'encryptedPin'=second_copy and item->>'verifier'=second_hash),'own copy is saved after own session was invalidated';
 failed:=false;
 begin perform app_api.manage_pin_with_copy(repeat('e',64),gen_random_uuid(),participant,5,'disable',null,first_copy); exception when invalid_parameter_value then failed:=true; end;
 assert failed,'disable cannot introduce a copy';
 failed:=false;
 begin perform app_api.manage_pin_with_copy(repeat('e',64),gen_random_uuid(),participant,5,'set',first_hash,null); exception when invalid_parameter_value then failed:=true; end;
 assert failed,'new set requires an encrypted copy';
 reset role;
 assert (select token_hash=repeat('a',64) from app_private.access_links where id=participant),'legacy private URL hash remains intact';
 assert (select version from app_private.pin_credentials where link_id=participant)=5,'capture does not increment credential version';
 assert (select count(*) from app_private.pin_audit_events where target_link_id=participant and action='pin.set')=3,'management retries do not duplicate audit';
 failed:=false;
 begin update app_private.pin_credentials set encrypted_pin='not-an-envelope' where link_id=participant; exception when check_violation then failed:=true; end;
 assert failed,'database rejects malformed encrypted envelopes';
 -- Direct maintenance changing any identity field also clears copies.
 update app_private.pin_credentials set verifier=first_hash where link_id=participant;
 assert (select encrypted_pin is null from app_private.pin_credentials where link_id=participant);
 update app_private.pin_credentials set encrypted_pin=first_copy where link_id=participant;
 update app_private.pin_credentials set version=version+1 where link_id=participant;
 assert (select encrypted_pin is null from app_private.pin_credentials where link_id=participant);
 update app_private.pin_credentials set encrypted_pin=first_copy where link_id=participant;
 update app_private.pin_credentials set enabled=false where link_id=participant;
 assert (select encrypted_pin is null from app_private.pin_credentials where link_id=participant);
 assert not has_table_privilege('cusco_bff','app_private.pin_credentials','SELECT');
 assert not has_table_privilege('cusco_bff','app_private.pin_credentials','UPDATE');
 assert not exists(
  select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
  where p.oid in ('app_api.export_pin_credentials(text)'::regprocedure,
    'app_api.manage_pin_with_copy(text,uuid,uuid,integer,text,text,text)'::regprocedure,
    'app_api.exchange_pin_with_copy(uuid,integer,integer,text,text,text)'::regprocedure)
   and a.grantee=0 and a.privilege_type='EXECUTE'
 ),'no PUBLIC execution grants';
end $$;
rollback;
