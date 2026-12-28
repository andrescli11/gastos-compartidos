-- One-off expenses as they were saved before ADR044. Checked afterwards by
-- personal-sharing.sql. Run in the disposable database.
do $$
declare owner uuid:='0a000000-0000-4000-8000-000000000001'; h text:=repeat('1a',32); space uuid; me uuid; r jsonb; luis uuid; marta uuid; one uuid; saved jsonb;
begin
  insert into app_private.accounts(id,display_name) values(owner,'Dueña antigua');
  perform app_private.make_personal_space(owner);
  update app_private.accounts set login_link_id=(select link_id from app_private.space_members where account_id=owner) where id=owner;
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) select l.trip_id,l.id,h,l.version,clock_timestamp()+interval '1 hour'
    from app_private.accounts a join app_private.access_links l on l.id=a.login_link_id where a.id=owner;
  r:=app_api.loose_people(h,array['Luis Antiguo','Marta Antigua']);
  space:=(r->>'space')::uuid; luis:=(r->'people'->>0)::uuid; marta:=(r->'people'->>1)::uuid;
  one:=(app_api.loose_unnamed(h,1)->'people'->>0)::uuid;
  perform set_config('app.space_id',space::text,true);
  me:=(app_api.session_context(h)->>'participantId')::uuid;
  saved:=app_api.mutate_expense(h,gen_random_uuid(),jsonb_build_object('operation','create','payerId',me,'description','Taxi antiguo','spentOn','2026-12-20','currency','PEN','amountMinor','900',
    'splits',jsonb_build_array(jsonb_build_object('participantId',me,'amountMinor','300'),jsonb_build_object('participantId',luis,'amountMinor','300'),jsonb_build_object('participantId',one,'amountMinor','300')),
    'items',jsonb_build_array(jsonb_build_object('name','Ida','amountMinor','900','participantIds',jsonb_build_array(me,luis,one)))));
  perform app_api.mutate_expense(h,gen_random_uuid(),(saved-'state'-'source'-'version')||jsonb_build_object('operation','update','expectedVersion',1,'description','Taxi antiguo corregido'));
  perform app_api.mutate_expense(h,gen_random_uuid(),jsonb_build_object('operation','create','payerId',luis,'description','Cena antigua','spentOn','2026-12-21','currency','USD','amountMinor','500',
    'splits',jsonb_build_array(jsonb_build_object('participantId',me,'amountMinor','200'),jsonb_build_object('participantId',marta,'amountMinor','300'))));
  perform set_config('app.space_id','',true);
end $$;
