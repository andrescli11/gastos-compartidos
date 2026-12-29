-- ADR049: 200 records a day per person and space. Run in the disposable database.
begin;
do $$
declare
  owner uuid:=gen_random_uuid(); h text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  space uuid; me uuid; link uuid; other uuid; command jsonb; key uuid:=gen_random_uuid(); n integer;
begin
  insert into app_private.accounts(id,display_name) values(owner,'Ana R');
  perform app_private.make_personal_space(owner,owner);
  update app_private.accounts set login_link_id=owner where id=owner;
  perform app_private.open_session(owner,h);
  space:=(app_api.space_create(h,gen_random_uuid(),'Feria R')->>'id')::uuid;
  other:=(app_api.space_create(h,gen_random_uuid(),'Otro R')->>'id')::uuid;
  select l.participant_id,l.id into me,link from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.trip_id=space and m.account_id=owner;
  perform set_config('app.space_id',space::text,true);
  command:=jsonb_build_object('operation','create','sourceType','manual','rows',jsonb_build_array(jsonb_build_object(
    'id',gen_random_uuid(),'sourceRow',1,'description','Helado','spentOn','2026-12-20','amountMinor','1000','currency','PEN','payerId',me,
    'splits',jsonb_build_array(jsonb_build_object('participantId',me,'amountMinor','1000')),'selected',true,'reviewed',true,'keepBoth',false,'evidence','')));
  insert into app_private.import_jobs(trip_id,owner_participant_id,created_by_link_id,source_type,rows) select space,me,link,'manual','[]' from generate_series(1,199);
  perform app_api.mutate_import(h,key,command);
  begin
    perform app_api.mutate_import(h,gen_random_uuid(),command);
    raise exception 'accepted 201';
  exception when others then if sqlerrm<>'rate_limited' then raise; end if; end;
  -- A retry of an accepted one is not a new record.
  perform app_api.mutate_import(h,key,command);
  select count(*) into n from app_private.import_jobs where trip_id=space;
  if n<>200 then raise exception 'wrong count %',n; end if;
  -- After a day they no longer count.
  update app_private.import_jobs set created_at=created_at-interval '25 hours' where id=(select id from app_private.import_jobs where trip_id=space and rows='[]' limit 1);
  perform app_api.mutate_import(h,gen_random_uuid(),command);
  perform set_config('app.space_id','',true);
end $$;
rollback;
