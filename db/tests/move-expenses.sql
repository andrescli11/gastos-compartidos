-- ADR047: moving an expense to another space. Run in the disposable database.
begin;
create function pg_temp.raises(p_code text,p_call text) returns void language plpgsql as $$
begin
  execute p_call;
  raise exception 'accepted: %',p_call using errcode='XX999';
exception when others then
  if sqlstate<>p_code then raise exception 'expected % but got % (%) in %',p_code,sqlstate,sqlerrm,p_call; end if;
end $$;
create function pg_temp.spend(h text,space uuid,command jsonb) returns uuid language plpgsql as $$
declare r uuid;
begin
  perform set_config('app.space_id',space::text,true);
  r:=(app_api.mutate_expense(h,gen_random_uuid(),jsonb_build_object('operation','create','spentOn','2026-12-10','currency','PEN')||command)->>'id')::uuid;
  perform set_config('app.space_id','',true);
  return r;
end $$;
create function pg_temp.listed(h text,space uuid) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('app.space_id',space::text,true); r:=app_api.list_expenses(h); perform set_config('app.space_id','',true); return r;
end $$;
create function pg_temp.equal(variadic who uuid[]) returns jsonb language sql as $$ select jsonb_agg(jsonb_build_object('participantId',w,'amountMinor','1000')) from unnest(who) w $$;
create function pg_temp.member(space uuid,person uuid) returns uuid language sql as $$ select l.participant_id from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.trip_id=space and m.account_id=person $$;
create function pg_temp.part(e uuid) returns jsonb language sql as $$ select jsonb_build_array(jsonb_build_object('expense',id,'version',version)) from app_private.expenses where id=e $$;
create function pg_temp.new_id(r jsonb) returns uuid language sql as $$ select (r#>>'{expenses,0}')::uuid $$;
do $$
declare
  person uuid; h jsonb:='{}'; r jsonb; key uuid:=gen_random_uuid(); n bigint; moved uuid; home uuid; bhome uuid; me uuid;
  ana uuid:=gen_random_uuid(); bruno uuid:=gen_random_uuid(); carla uuid:=gen_random_uuid(); elsa uuid:=gen_random_uuid(); eva uuid:=gen_random_uuid(); guest uuid:=gen_random_uuid();
  viaje uuid; oficina uuid; casa uuid; ajeno uuid; taxi uuid; cena uuid; solo uuid; hotel uuid; bus uuid; pan uuid; spot uuid;
begin
  foreach person in array array[ana,bruno,carla,elsa,eva] loop
    h:=h||jsonb_build_object(person,md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text));
    insert into app_private.accounts(id,display_name) values(person,case person when ana then 'Ana M' when bruno then 'Bruno M' when carla then 'Carla M' when elsa then 'Elsa M' else 'Eva M' end);
    perform app_private.make_personal_space(person,person);
    update app_private.accounts set login_link_id=person where id=person;
    insert into app_private.pin_credentials(link_id,verifier) values(person,'scrypt1$'||repeat('a',22)||'$'||repeat('b',86));
    perform app_private.open_session(person,h->>person::text);
  end loop;
  insert into app_private.accounts(id,display_name,created_by) values(guest,'Gil M',ana);
  insert into app_private.contacts(owner_id,person_id,name) select o,p,'x' from unnest(array[ana,bruno]) o,unnest(array[ana,bruno,carla,elsa]) p where o<>p;
  select id into home from app_private.trip where owner_account_id=ana and space_kind='personal';
  select id into bhome from app_private.trip where owner_account_id=bruno and space_kind='personal';
  me:=pg_temp.member(home,ana);
  viaje:=(app_api.space_create_with(h->>ana::text,gen_random_uuid(),'Viaje M',array[bruno,carla],'pair')->>'id')::uuid;
  oficina:=(app_api.space_create_with(h->>ana::text,gen_random_uuid(),'Oficina M',array[bruno,carla],'group')->>'id')::uuid;
  casa:=(app_api.space_create_with(h->>bruno::text,gen_random_uuid(),'Casa M',array[ana],'pair')->>'id')::uuid;
  ajeno:=(app_api.space_create_with(h->>bruno::text,gen_random_uuid(),'Ajeno M',array[carla],'pair')->>'id')::uuid;
  taxi:=pg_temp.spend(h->>ana::text,home,jsonb_build_object('payerId',me,'description','Taxi','amountMinor','3000','splits',pg_temp.equal(me,bruno,carla),
    'items',jsonb_build_array(jsonb_build_object('name','Ida','amountMinor','3000','participantIds',jsonb_build_array(me,bruno,carla)))));
  cena:=pg_temp.spend(h->>ana::text,home,jsonb_build_object('payerId',me,'description','Cena','amountMinor','3000','splits',pg_temp.equal(me,bruno,elsa)));
  solo:=pg_temp.spend(h->>ana::text,home,jsonb_build_object('payerId',me,'description','Solo','amountMinor','1000','splits',pg_temp.equal(me)));

  -- Where it can go, and who is missing there. A space of others is never named.
  r:=app_api.move_options(h->>ana::text,array[taxi,cena]);
  if r->'settled'<>'[]' or jsonb_array_length(r->'spaces')<>3 or r::text like '%Ajeno M%' or r::text like '%Personal%' then raise exception 'wrong options %',r; end if;
  if not r->'spaces' @> jsonb_build_array(
      jsonb_build_object('id',viaje,'members',3,'balanceType','pair','payer','[]'::jsonb,'missing',jsonb_build_array(jsonb_build_object('id',elsa,'name','Elsa M','canAdd',true,'expenses',jsonb_build_array(cena)))),
      jsonb_build_object('id',casa,'members',2,'missing',jsonb_build_array(jsonb_build_object('id',carla,'canAdd',false),jsonb_build_object('id',elsa,'canAdd',false))))
    then raise exception 'wrong missing people %',r; end if;
  perform pg_temp.raises('42501',format('select app_api.move_options(%L,%L)',h->>bruno::text,array[taxi]));
  perform pg_temp.raises('28000',format('select app_api.move_options(%L,%L)',repeat('0',64),array[taxi]));

  -- The preview says nothing changes, and changes nothing.
  r:=app_api.move_preview(h->>ana::text,pg_temp.part(taxi),viaje,'{}');
  if r<>'{"people":[],"books":[],"members":{}}' then raise exception 'wrong preview %',r; end if;
  if (select state from app_private.expenses where id=taxi)<>'active' or exists(select 1 from app_private.expenses where trip_id=viaje) or exists(select 1 from app_private.expense_moves where moved_by=ana) then raise exception 'the preview changed something'; end if;

  -- Only whoever can edit it, to a space of theirs, as it was reviewed.
  perform pg_temp.raises('42501',format('select app_api.move_confirm(%L,gen_random_uuid(),%L,%L,%L)',h->>bruno::text,pg_temp.part(taxi),viaje,'{}'));
  perform pg_temp.raises('42501',format('select app_api.move_confirm(%L,gen_random_uuid(),%L,%L,%L)',h->>eva::text,pg_temp.part(taxi),viaje,'{}'));
  perform pg_temp.raises('42501',format('select app_api.move_confirm(%L,gen_random_uuid(),%L,%L,%L)',h->>ana::text,pg_temp.part(taxi),ajeno,'{}'));
  perform pg_temp.raises('42501',format('select app_api.move_preview(%L,%L,%L,%L)',h->>ana::text,pg_temp.part(taxi),ajeno,'{}'));
  perform pg_temp.raises('22023',format('select app_api.move_confirm(%L,gen_random_uuid(),%L,%L,%L)',h->>ana::text,pg_temp.part(taxi),home,'{}'));
  perform pg_temp.raises('22023',format('select app_api.move_confirm(%L,gen_random_uuid(),%L,%L,%L)',h->>ana::text,pg_temp.part(taxi)||pg_temp.part(taxi),viaje,'{}'));
  perform pg_temp.raises('22023',format('select app_api.move_confirm(%L,gen_random_uuid(),%L,%L,%L)',h->>ana::text,'[]',viaje,'{}'));
  perform pg_temp.raises('40001',format('select app_api.move_confirm(%L,gen_random_uuid(),%L,%L,%L)',h->>ana::text,jsonb_build_array(jsonb_build_object('expense',taxi,'version',2)),viaje,'{}'));
  -- Nobody is added by surprise, nor somebody unrelated.
  perform pg_temp.raises('22023',format('select app_api.move_confirm(%L,gen_random_uuid(),%L,%L,%L)',h->>ana::text,pg_temp.part(cena),viaje,'{}'));
  perform pg_temp.raises('22023',format('select app_api.move_confirm(%L,gen_random_uuid(),%L,%L,%L)',h->>ana::text,pg_temp.part(taxi),viaje,array[elsa]));
  perform pg_temp.raises('42501',format('select app_api.move_confirm(%L,gen_random_uuid(),%L,%L,%L)',h->>ana::text,pg_temp.part(cena),casa,array[elsa]));

  -- It moves whole, once, and what each one owes stays.
  r:=app_api.move_confirm(h->>ana::text,key,pg_temp.part(taxi),viaje,'{}');
  if r is distinct from app_api.move_confirm(h->>ana::text,key,jsonb_build_array(jsonb_build_object('expense',taxi,'version',1)),viaje,'{}') then raise exception 'repeated'; end if;
  perform pg_temp.raises('23505',format('select app_api.move_confirm(%L,%L,%L,%L,%L)',h->>ana::text,key,pg_temp.part(cena),viaje,'{}'));
  moved:=pg_temp.new_id(r);
  r:=pg_temp.listed(h->>bruno::text,viaje);
  if jsonb_array_length(r)<>1 or r#>>'{0,description}'<>'Taxi' or r#>>'{0,spentOn}'<>'2026-12-10' or r#>>'{0,payerId}'<>pg_temp.member(viaje,ana)::text or r#>>'{0,amountMinor}'<>'3000'
    or not r#>'{0,items,0,participantIds}' @> to_jsonb(array[pg_temp.member(viaje,ana),pg_temp.member(viaje,bruno),pg_temp.member(viaje,carla)])
    or r#>'{0,moved}'<>jsonb_build_object('by','Ana M','mine',false,'from','Personal','on',(now() at time zone 'America/Lima')::date) then raise exception 'wrong moved expense %',r; end if;
  if (pg_temp.listed(h->>ana::text,viaje)#>>'{0,moved,mine}')<>'true' or not exists(select 1 from jsonb_array_elements(app_api.month_expenses(h->>ana::text,'2026-12-01')) x where x#>>'{moved,from}'='Personal' and x->>'spaceId'=viaje::text and x->>'ledgerId'=viaje::text) then raise exception 'the note is missing'; end if;
  if pg_temp.listed(h->>ana::text,home)::text like '%Taxi%' or pg_temp.listed(h->>bruno::text,bhome)::text like '%Taxi%' then raise exception 'still in Personal'; end if;
  if (select state from app_private.expenses where id=taxi)<>'voided' or (select count(*) from app_private.expense_revisions where expense_id=taxi)<>2 or not exists(select 1 from app_private.expense_moves where expense_id=moved and from_expense_id=taxi and from_trip_id<>viaje) then raise exception 'no trace'; end if;
  if app_api.cross_space_review(h->>ana::text,bruno,'PEN')->>'netMinor'<>'2000' or app_api.cross_space_review(h->>ana::text,carla,'PEN')->>'netMinor'<>'1000' then raise exception 'balances changed'; end if;
  perform pg_temp.raises('40001',format('select app_api.move_confirm(%L,gen_random_uuid(),%L,%L,%L)',h->>ana::text,pg_temp.part(taxi),viaje,'{}'));

  -- Several at once, adding whoever is missing; all or none.
  perform pg_temp.raises('40001',format('select app_api.move_confirm(%L,gen_random_uuid(),%L,%L,%L)',h->>ana::text,pg_temp.part(cena)||jsonb_build_array(jsonb_build_object('expense',solo,'version',9)),viaje,array[elsa]));
  if pg_temp.member(viaje,elsa) is not null or (select state from app_private.expenses where id=cena)<>'active' then raise exception 'half moved'; end if;
  r:=app_api.move_confirm(h->>ana::text,gen_random_uuid(),pg_temp.part(cena)||pg_temp.part(solo),viaje,array[elsa]);
  if jsonb_array_length(r->'expenses')<>2 or jsonb_array_length(pg_temp.listed(h->>elsa::text,viaje))<>3 or app_api.cross_space_review(h->>elsa::text,ana,'PEN')->>'netMinor'<>'-1000' then raise exception 'wrong batch %',r; end if;
  cena:=pg_temp.new_id(r); solo:=(r#>>'{expenses,1}')::uuid;

  -- To a netted space: the review carries both books, and paying for another stops it.
  r:=app_api.move_preview(h->>ana::text,pg_temp.part(moved),oficina,'{}');
  if jsonb_array_length(r->'books')<>1 or jsonb_array_length(r#>'{books,0,before,expenses}')<>0 or jsonb_array_length(r#>'{books,0,after,expenses}')<>1
    or not r->'people' @> jsonb_build_array(jsonb_build_object('id',bruno,'currency','PEN','beforeMinor','2000','afterMinor','1000'),jsonb_build_object('id',carla,'beforeMinor','1000','afterMinor','0'))
    or r#>>array['members',pg_temp.member(oficina,bruno)::text,'id']<>bruno::text then raise exception 'wrong netted preview %',r; end if;
  perform app_api.cover_confirm(h->>bruno::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',cena,'person',pg_temp.member(viaje,elsa),'version',1)),false,false);
  if not app_api.move_options(h->>ana::text,array[cena])->'spaces' @> jsonb_build_array(jsonb_build_object('id',oficina,'covers',jsonb_build_array(cena))) then raise exception 'cover not announced'; end if;
  perform pg_temp.raises('22023',format('select app_api.move_confirm(%L,gen_random_uuid(),%L,%L,%L)',h->>ana::text,pg_temp.part(cena),oficina,array[elsa]));
  -- In another space, Personal included, who pays for whom goes along.
  r:=app_api.move_confirm(h->>ana::text,gen_random_uuid(),pg_temp.part(cena),home,'{}');
  cena:=pg_temp.new_id(r);
  r:=(select x from jsonb_array_elements(pg_temp.listed(h->>ana::text,home)) x where x->>'id'=cena::text);
  if r->'covers'<>jsonb_build_array(jsonb_build_object('participantId',elsa,'byId',bruno,'gift',false)) or r#>>'{moved,from}'<>'Viaje M' or r->>'ledgerId' is null then raise exception 'wrong in Personal %',r; end if;
  if app_api.cross_space_review(h->>ana::text,elsa,'PEN')->>'netMinor'<>'0' or app_api.cross_space_review(h->>elsa::text,bruno,'PEN')->>'netMinor'<>'-1000' or app_api.cross_space_review(h->>ana::text,bruno,'PEN')->>'netMinor'<>'3000' then raise exception 'the cover changed'; end if;
  r:=app_api.move_confirm(h->>ana::text,gen_random_uuid(),pg_temp.part(solo),home,'{}');
  if (select trip_id from app_private.expenses where id=pg_temp.new_id(r))<>home then raise exception 'not only mine'; end if;

  -- Paid parts stay where they were paid. What was undone no longer counts.
  hotel:=pg_temp.spend(h->>bruno::text,viaje,jsonb_build_object('payerId',pg_temp.member(viaje,bruno),'description','Hotel','amountMinor','2000','splits',pg_temp.equal(pg_temp.member(viaje,bruno),pg_temp.member(viaje,carla))));
  if jsonb_array_length(app_api.move_options(h->>bruno::text,array[hotel])->'spaces')<>4 then raise exception 'wrong spaces of another person'; end if;
  perform app_api.cross_space_confirm(h->>bruno::text,carla,'PEN',gen_random_uuid(),app_api.cross_space_review(h->>bruno::text,carla,'PEN'));
  if app_api.move_options(h->>bruno::text,array[hotel])->'settled'<>jsonb_build_array(hotel) then raise exception 'settled not announced'; end if;
  perform pg_temp.raises('55000',format('select app_api.move_confirm(%L,gen_random_uuid(),%L,%L,%L)',h->>bruno::text,pg_temp.part(hotel),ajeno,'{}'));
  -- The name of the space it left is only for its members.
  bus:=pg_temp.spend(h->>bruno::text,ajeno,jsonb_build_object('payerId',pg_temp.member(ajeno,bruno),'description','Bus','amountMinor','1000','splits',pg_temp.equal(pg_temp.member(ajeno,bruno))));
  perform app_api.move_confirm(h->>bruno::text,gen_random_uuid(),pg_temp.part(bus),casa,'{}');
  r:=pg_temp.listed(h->>ana::text,casa);
  if r#>'{0,moved,from}'<>'null' or r::text like '%Ajeno%' or pg_temp.listed(h->>bruno::text,casa)#>>'{0,moved,from}'<>'Ajeno M' then raise exception 'the name of a foreign space %',r; end if;

  -- From a netted space, also after a payment that did not use it.
  pan:=pg_temp.spend(h->>ana::text,oficina,jsonb_build_object('payerId',pg_temp.member(oficina,ana),'description','Pan','amountMinor','2000','splits',pg_temp.equal(pg_temp.member(oficina,ana),pg_temp.member(oficina,bruno))));
  r:=app_api.move_preview(h->>ana::text,pg_temp.part(pan),casa,'{}');
  if jsonb_array_length(r#>'{books,0,after,expenses}')<>0 or not r->'people' @> jsonb_build_array(jsonb_build_object('id',bruno,'beforeMinor','3000','afterMinor','4000')) then raise exception 'wrong preview out of a netted space %',r; end if;
  perform app_api.move_confirm(h->>ana::text,gen_random_uuid(),pg_temp.part(pan),casa,'{}');

  -- A guest: whoever acts for them moves what they paid, where they still can.
  perform app_api.space_member_add(h->>ana::text,viaje,guest,'Gil M');
  bus:=pg_temp.spend(h->>ana::text,viaje,jsonb_build_object('payerId',pg_temp.member(viaje,guest),'description','Peaje','amountMinor','2000','splits',pg_temp.equal(pg_temp.member(viaje,guest),pg_temp.member(viaje,ana))));
  r:=app_api.move_options(h->>ana::text,array[bus])->'spaces';
  if not r @> jsonb_build_array(jsonb_build_object('id',casa,'payer',jsonb_build_array(bus)),jsonb_build_object('id',oficina,'payer','[]'::jsonb,'missing',jsonb_build_array(jsonb_build_object('id',guest,'canAdd',true))),jsonb_build_object('id',home,'payer','[]'::jsonb,'missing','[]'::jsonb)) then raise exception 'wrong guest options %',r; end if;
  perform app_api.move_confirm(h->>ana::text,gen_random_uuid(),pg_temp.part(bus),oficina,array[guest]);
  if pg_temp.listed(h->>ana::text,oficina)#>>'{0,payerId}'<>pg_temp.member(oficina,guest)::text then raise exception 'wrong guest payer'; end if;
  -- The administrator of a space moves nothing in the name of others elsewhere.
  if coalesce(current_setting('app.space_id',true),'')<>'' then raise exception 'the space stayed selected'; end if;
end $$;
do $$ begin
  if has_table_privilege('cusco_bff','app_private.expense_moves','select') or has_function_privilege('cusco_bff','app_private.move_expenses(text,uuid,jsonb,uuid,uuid[])','execute')
    or not has_function_privilege('cusco_bff','app_api.move_confirm(text,uuid,jsonb,uuid,uuid[])','execute') then raise exception 'wrong grants'; end if;
end $$;
rollback;
