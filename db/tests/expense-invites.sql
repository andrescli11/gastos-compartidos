-- ADR052: people who join an expense from a link. Run in the disposable database.
begin;
create function pg_temp.raises(p_code text,p_message text,p_call text) returns void language plpgsql as $$
begin
  execute p_call;
  raise exception 'accepted: %',p_call using errcode='XX999';
exception when others then
  if sqlstate<>p_code or sqlerrm<>p_message then raise exception 'expected % % but got % (%) in %',p_code,p_message,sqlstate,sqlerrm,p_call; end if;
end $$;
create function pg_temp.key(v text) returns text language sql as $$ select encode(sha256(v::bytea),'hex') $$;
create function pg_temp.member(space uuid,person uuid) returns uuid language sql as $$ select l.participant_id from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.trip_id=space and m.account_id=person $$;
-- An expense that is entirely of whoever records it.
create function pg_temp.own(h text,space uuid,person uuid,more jsonb default '{}') returns uuid language plpgsql as $$
declare mine uuid:=pg_temp.member(space,person); r jsonb;
begin
  perform set_config('app.space_id',space::text,true);
  r:=app_api.mutate_expense(h,gen_random_uuid(),jsonb_build_object('operation','create','payerId',mine,'description','Cena I','spentOn','2026-12-10','currency','PEN','amountMinor','24000',
    'splits',jsonb_build_array(jsonb_build_object('participantId',mine,'amountMinor','24000')))||replace(more::text,'ME',mine::text)::jsonb);
  perform set_config('app.space_id','',true);
  return (r->>'id')::uuid;
end $$;
create function pg_temp.person(state jsonb,p_name text) returns jsonb language sql as $$ select v from jsonb_array_elements(state->'list') v where v->>'name'=p_name $$;
create function pg_temp.part(state jsonb,p_name text,share text,more jsonb default '{}') returns jsonb language sql as $$ select jsonb_build_object('person',pg_temp.person(state,p_name)->'id','shareMinor',share)||more $$;
create function pg_temp.debts(e uuid) returns jsonb language sql as $$
  select coalesce(jsonb_object_agg(app_private.person_name((v->>'senderId')::uuid)||'>'||app_private.person_name((v->>'receiverId')::uuid),v->>'amountMinor'),'{}')
  from jsonb_array_elements(app_private.settlement_positions_json((select trip_id from app_private.expenses where id=e))->'positions') v where (v->>'expenseId')::uuid=e $$;
do $$
declare
  ana uuid:=gen_random_uuid(); bruno uuid:=gen_random_uuid(); carla uuid:=gen_random_uuid(); eva uuid:=gen_random_uuid(); diego uuid:=gen_random_uuid(); person uuid; h jsonb:='{}';
  home uuid; casa uuid; e uuid; i uuid; t text; s jsonb; r jsonb; g jsonb; k uuid; ledger bigint; things jsonb; before jsonb;
begin
  foreach person in array array[ana,bruno,carla,eva] loop
    h:=h||jsonb_build_object(person,md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text));
    insert into app_private.accounts(id,display_name) values(person,case person when ana then 'Ana I' when bruno then 'Bruno I' when carla then 'Carla I' else 'Eva I' end);
    perform app_private.make_personal_space(person,person);
    update app_private.accounts set login_link_id=person where id=person;
    insert into app_private.pin_credentials(link_id,verifier) values(person,'scrypt1$'||repeat('a',22)||'$'||repeat('b',86));
    perform app_private.open_session(person,h->>person::text);
  end loop;
  insert into app_private.accounts(id,display_name,created_by) values(diego,'Diego I',ana);
  insert into app_private.contacts(owner_id,person_id,name) values(ana,bruno,'Bruno I'),(bruno,ana,'Ana I'),(ana,diego,'Diego I') on conflict do nothing;
  select id into home from app_private.trip where owner_account_id=ana and space_kind='personal';
  casa:=(app_api.space_create_with(h->>ana::text,gen_random_uuid(),'Casa I',array[bruno],'pair')->>'id')::uuid;
  things:='{"items":[{"name":"Ceviche","amountMinor":"9000","participantIds":["ME"]},{"name":"Jarra","amountMinor":"13000","participantIds":["ME"]},{"name":"Propina","amountMinor":"2000","participantIds":[]}]}';

  -- Opening: only one's own, whole expense, and only one link at a time.
  e:=pg_temp.own(h->>ana::text,home,ana,things||'{"place":"La Caleta","bank":{"concept":"POS 123"}}'); i:=gen_random_uuid(); t:=pg_temp.key('uno');
  perform pg_temp.raises('42501','split_forbidden',format('select app_api.split_open(%L,%L,%L,%L,''items'',null,null)',h->>bruno::text,e,i,t));
  perform pg_temp.raises('22023','invalid_split',format('select app_api.split_open(%L,%L,%L,%L,''items'',1,null)',h->>ana::text,e,i,t));
  perform pg_temp.raises('22023','invalid_split',format('select app_api.split_open(%L,%L,%L,%L,''other'',null,null)',h->>ana::text,e,i,t));
  s:=app_api.split_open(h->>ana::text,e,i,t,'items',3,null);
  if s->>'id'<>i::text or jsonb_array_length(s->'list')<>1 or s#>>'{space,personal}'<>'true' then raise exception 'wrong opening %',s; end if;
  if app_api.split_open(h->>ana::text,e,gen_random_uuid(),pg_temp.key('dos'),'equal',null,null)->>'id'<>i::text then raise exception 'two links'; end if;
  -- While it is open nothing touches the expense.
  perform set_config('app.space_id',home::text,true);
  perform pg_temp.raises('55000','split_open',format('select app_api.mutate_expense(%L,gen_random_uuid(),%L)',h->>ana::text,jsonb_build_object('operation','void','id',e,'expectedVersion',1)));
  perform set_config('app.space_id','',true);

  -- What a stranger with the link reads: this expense, and nothing private.
  if app_api.split_view(pg_temp.key('nada'),null,null) is not null then raise exception 'unknown link answered'; end if;
  g:=app_api.split_view(t,pg_temp.key('b'),null);
  if g->>'known'<>'false' or g#>>'{expense,place}'<>'La Caleta' or g::text ~ 'POS 123' or g ?| array['id','expenseId','space'] or g::text ~ 'known":\[|"member"|putMinor":"' or g::text like '%'||ana||'%' or g::text like '%'||e||'%' then raise exception 'too much %',g; end if;

  -- Joining by name, by session, with the limit and repeated names.
  perform pg_temp.raises('22023','invalid_person',format('select app_api.split_join(%L,%L,null,''  '')',t,pg_temp.key('b')));
  perform pg_temp.raises('28000','invalid_session',format('select app_api.split_join(%L,%L,null,null)',t,pg_temp.key('b')));
  perform app_api.split_join(t,pg_temp.key('b'),null,'Diego I'); perform app_api.split_join(t,pg_temp.key('b'),null,'Diego I');
  perform pg_temp.raises('23505','split_name_taken',format('select app_api.split_join(%L,%L,null,'' diego i '')',t,pg_temp.key('c')));
  perform app_api.split_join(t,null,h->>carla::text,null);
  perform pg_temp.raises('55000','split_full',format('select app_api.split_join(%L,%L,null,''Fabio'')',t,pg_temp.key('f')));
  perform pg_temp.raises('22023','invalid_count',format('select app_api.split_change(%L,%L,''{"operation":"people","people":2}'')',h->>ana::text,i));
  perform pg_temp.raises('42501','split_forbidden',format('select app_api.split_change(%L,%L,''{"operation":"people","people":4}'')',h->>bruno::text,i));
  perform app_api.split_change(h->>ana::text,i,'{"operation":"people","people":4}');
  if jsonb_array_length(app_api.split_view(t,null,h->>carla::text)->'list')<>3 or app_api.split_view(t,null,h->>carla::text)->>'known'<>'true' then raise exception 'wrong people'; end if;
  if app_api.split_state(h->>ana::text,null)->e::text<>'{"people":4,"joined":3}' or app_api.split_state(h->>bruno::text,null)<>'{}' or app_api.split_state(h->>bruno::text,e) is not null then raise exception 'wrong list'; end if;

  -- Choosing: only what exists, and only their own.
  perform pg_temp.raises('42501','split_forbidden',format('select app_api.split_choose(%L,%L,null,''{"ready":true}'')',t,pg_temp.key('f')));
  foreach r in array array['{"choice":{"items":[2]}}','{"choice":{"items":[0,0]}}','{"choice":{"items":[7]}}','{"choice":{"items":["0"]}}','{"choice":{"items":[-1]}}','{"choice":{"amount":"5"}}','{"choice":[]}','{"other":1}']::jsonb[] loop
    perform pg_temp.raises('22023','invalid_choice',format('select app_api.split_choose(%L,%L,null,%L)',t,pg_temp.key('b'),r)); end loop;
  perform app_api.split_choose(t,pg_temp.key('b'),null,'{"choice":{"items":[0,1]},"ready":true}');
  perform app_api.split_choose(t,null,h->>carla::text,'{"choice":{"items":[1]},"ready":true,"putMinor":"4000"}');
  perform app_api.split_choose(t,null,h->>ana::text,'{"choice":{"items":[1]},"ready":true}');
  perform pg_temp.raises('22023','invalid_put',format('select app_api.split_choose(%L,%L,null,''{"putMinor":"24000"}'')',t,pg_temp.key('b')));
  if app_api.split_view(t,pg_temp.key('b'),null)::text ~ '"4000"' then raise exception 'saw what another put'; end if;
  s:=app_api.split_state(h->>ana::text,e);
  if pg_temp.person(s,'Carla I')->>'putState'<>'said' or pg_temp.person(s,'Diego I')#>>'{known,0,id}'<>diego::text then raise exception 'wrong state %',s; end if;

  -- Saving needs what was reviewed, the money confirmed and the exact total.
  before:=app_private.settlement_positions_json(home);
  r:=jsonb_build_object('place','here','parts',jsonb_build_array(pg_temp.part(s,'Ana I','4800'),pg_temp.part(s,'Diego I','14400',jsonb_build_object('as',diego)),pg_temp.part(s,'Carla I','4800')),
    'items',jsonb_build_array(jsonb_build_object('name','Ceviche','amountMinor','9000','participantIds',jsonb_build_array(pg_temp.person(s,'Diego I')->'id')),
      jsonb_build_object('name','Jarra','amountMinor','13000','participantIds',jsonb_build_array(pg_temp.person(s,'Ana I')->'id',pg_temp.person(s,'Carla I')->'id',pg_temp.person(s,'Diego I')->'id')),
      '{"name":"Propina","amountMinor":"2000","participantIds":[]}'::jsonb));
  perform pg_temp.raises('22023','put_unconfirmed',format('select app_api.split_finish(%L,gen_random_uuid(),%L,%s,%L)',h->>ana::text,i,s->>'revision',r));
  perform pg_temp.raises('40001','expense_version_conflict',format('select app_api.split_change(%L,%L,%L)',h->>ana::text,i,jsonb_build_object('operation','confirmPut','person',pg_temp.person(s,'Carla I')->'id','putMinor','5000')));
  s:=app_api.split_change(h->>ana::text,i,jsonb_build_object('operation','confirmPut','person',pg_temp.person(s,'Carla I')->'id','putMinor','4000'));
  perform pg_temp.raises('40001','expense_version_conflict',format('select app_api.split_finish(%L,gen_random_uuid(),%L,%s,%L)',h->>ana::text,i,(s->>'revision')::int-1,r));
  perform pg_temp.raises('42501','split_forbidden',format('select app_api.split_finish(%L,gen_random_uuid(),%L,%s,%L)',h->>carla::text,i,s->>'revision',r));
  perform pg_temp.raises('22023','invalid_split',format('select app_api.split_finish(%L,gen_random_uuid(),%L,%s,%L)',h->>ana::text,i,s->>'revision',jsonb_set(r,'{parts,0,shareMinor}','"4801"')));
  perform pg_temp.raises('22023','invalid_split',format('select app_api.split_finish(%L,gen_random_uuid(),%L,%s,%L)',h->>ana::text,i,s->>'revision',jsonb_set(r,'{place}','"add"')));
  perform pg_temp.raises('42501','person_forbidden',format('select app_api.split_finish(%L,gen_random_uuid(),%L,%s,%L)',h->>ana::text,i,s->>'revision',jsonb_set(r,'{parts,1,as}',to_jsonb(eva))));
  if app_private.settlement_positions_json(home)<>before or (select state from app_private.expenses where id=e)<>'active' then raise exception 'something changed'; end if;
  k:=gen_random_uuid(); g:=app_api.split_finish(h->>ana::text,k,i,(s->>'revision')::int,r);
  set constraints all immediate; set constraints all deferred;
  if app_api.split_finish(h->>ana::text,k,i,(s->>'revision')::int,r)->>'expenseId'<>g->>'expenseId' then raise exception 'saved twice'; end if;
  if g->>'spaceId'<>home::text then raise exception 'not in Personal %',g; end if;
  if pg_temp.debts((g->>'expenseId')::uuid)<>'{"Diego I>Ana I":"14400","Carla I>Ana I":"800"}' then raise exception 'wrong debts %',pg_temp.debts((g->>'expenseId')::uuid); end if;
  if (select state from app_private.expenses where id=e)<>'voided' or (select (place,bank->>'concept') from app_private.expenses where id=(g->>'expenseId')::uuid) is distinct from ('La Caleta'::text,'POS 123'::text) then raise exception 'details lost'; end if;
  if (select items#>>'{0,participantIds,0}' from app_private.expenses where id=(g->>'expenseId')::uuid)<>pg_temp.member((select trip_id from app_private.expenses where id=(g->>'expenseId')::uuid),diego)::text then raise exception 'items lost'; end if;
  -- Carla joined with her user: she sees this expense and nothing else of Ana.
  if not app_private.space_open((select trip_id from app_private.expenses where id=(g->>'expenseId')::uuid),carla) or app_private.space_open(home,carla) then raise exception 'wrong access'; end if;
  if not exists(select 1 from app_private.contacts where owner_id=ana and person_id=carla) or not exists(select 1 from app_private.contacts where owner_id=carla and person_id=ana) then raise exception 'not contacts'; end if;

  -- After saving: their part for who took part, nothing for the rest, no changes.
  s:=app_api.split_view(t,pg_temp.key('b'),null);
  if pg_temp.person(s,'Diego I')->>'shareMinor'<>'14400' or pg_temp.person(s,'Diego I')->'debts'<>'[{"other":"Ana I","fromMe":true,"amountMinor":"14400"}]' or pg_temp.person(s,'Carla I') ? 'shareMinor' then raise exception 'wrong result %',s; end if;
  if app_api.split_view(t,pg_temp.key('zz'),null)<>'{"closed":"saved","owner":"Ana I"}' then raise exception 'closed link told more'; end if;
  perform pg_temp.raises('55000','split_closed',format('select app_api.split_choose(%L,%L,null,''{"ready":false}'')',t,pg_temp.key('b')));
  perform pg_temp.raises('55000','split_closed',format('select app_api.split_join(%L,%L,null,''Hugo'')',t,pg_temp.key('zz')));
  -- Shared already: it cannot be opened again.
  perform pg_temp.raises('55000','split_not_individual',format('select app_api.split_open(%L,%L,gen_random_uuid(),%L,''equal'',null,null)',h->>ana::text,g->>'expenseId',pg_temp.key('tres')));

  -- By amounts, in a shared space: nobody goes over what is left.
  e:=pg_temp.own(h->>ana::text,casa,ana); i:=gen_random_uuid(); t:=pg_temp.key('monto');
  perform pg_temp.raises('22023','invalid_split',format('select app_api.split_open(%L,%L,%L,%L,''items'',null,null)',h->>ana::text,e,i,t));
  s:=app_api.split_open(h->>ana::text,e,i,t,'amount',null,jsonb_build_array(jsonb_build_object('participantId',pg_temp.member(casa,bruno),'amountMinor','10000')));
  if pg_temp.person(s,'Bruno I')->>'putMinor'<>'10000' or pg_temp.person(s,'Bruno I')->>'joined'<>'false' or pg_temp.person(s,'Bruno I')->>'member'<>'true' then raise exception 'known payer lost %',s; end if;
  perform app_api.split_join(t,null,h->>bruno::text,null);
  perform app_api.split_join(t,null,h->>eva::text,null);
  perform app_api.split_join(t,pg_temp.key('n'),null,'Nora');
  perform app_api.split_choose(t,null,h->>bruno::text,'{"choice":{"amount":"8000"},"ready":true}');
  perform pg_temp.raises('22023','invalid_choice',format('select app_api.split_choose(%L,null,%L,''{"choice":{"amount":"16001"}}'')',t,h->>eva::text));
  perform app_api.split_choose(t,null,h->>eva::text,'{"choice":{"amount":"7000"},"ready":true}');
  g:=app_api.split_view(t,null,h->>eva::text);
  if g->>'takenMinor'<>'15000' or pg_temp.person(g,'Bruno I') ? 'choice' then raise exception 'another amount shown %',g; end if;
  perform app_api.split_choose(t,pg_temp.key('n'),null,'{"leave":true}');
  if jsonb_array_length(app_api.split_state(h->>ana::text,e)->'list')<>3 then raise exception 'did not leave'; end if;
  perform app_api.split_join(t,pg_temp.key('n'),null,'Nora'); perform app_api.split_choose(t,pg_temp.key('n'),null,'{"choice":{"amount":"2000"}}');
  s:=app_api.split_state(h->>ana::text,e);
  r:=jsonb_build_object('place','here','parts',jsonb_build_array(pg_temp.part(s,'Ana I','7000'),pg_temp.part(s,'Bruno I','8000'),pg_temp.part(s,'Eva I','7000'),pg_temp.part(s,'Nora','2000')));
  -- Somebody is not in the space: it has to be decided.
  perform pg_temp.raises('22023','move_people_missing',format('select app_api.split_finish(%L,gen_random_uuid(),%L,%s,%L)',h->>ana::text,i,s->>'revision',r));
  if exists(select 1 from app_private.contacts where owner_id=ana and person_id=eva) then raise exception 'half saved'; end if;
  select ledger_version into ledger from app_private.trip where id=casa;
  g:=app_api.split_finish(h->>ana::text,gen_random_uuid(),i,(s->>'revision')::int,jsonb_set(r,'{place}','"add"'));
  set constraints all immediate; set constraints all deferred;
  if g->>'expenseId'<>e::text or pg_temp.debts(e)<>'{"Eva I>Ana I":"7000","Nora>Bruno I":"2000"}' or app_private.space_role(casa,eva) is null then raise exception 'wrong space split % %',g,pg_temp.debts(e); end if;

  -- A new space with only them, and Personal from a shared space.
  e:=pg_temp.own(h->>ana::text,casa,ana); i:=gen_random_uuid(); t:=pg_temp.key('igual');
  s:=app_api.split_open(h->>ana::text,e,i,t,'equal',null,null); perform app_api.split_join(t,pg_temp.key('h'),null,'Hugo');
  s:=app_api.split_state(h->>ana::text,e);
  r:=jsonb_build_object('place','new','name','Cena I','parts',jsonb_build_array(pg_temp.part(s,'Ana I','12000'),pg_temp.part(s,'Hugo','12000')));
  g:=app_api.split_finish(h->>ana::text,gen_random_uuid(),i,(s->>'revision')::int,r);
  set constraints all immediate; set constraints all deferred;
  if (select name from app_private.trip where id=(g->>'spaceId')::uuid)<>'Cena I' or (select count(*) from app_private.space_members where trip_id=(g->>'spaceId')::uuid)<>2 or pg_temp.debts((g->>'expenseId')::uuid)<>'{"Hugo>Ana I":"12000"}' then raise exception 'wrong new space'; end if;
  e:=pg_temp.own(h->>ana::text,casa,ana); i:=gen_random_uuid(); t:=pg_temp.key('pers');
  s:=app_api.split_open(h->>ana::text,e,i,t,'equal',null,null); perform app_api.split_join(t,pg_temp.key('h'),null,'Iris');
  s:=app_api.split_state(h->>ana::text,e);
  g:=app_api.split_finish(h->>ana::text,gen_random_uuid(),i,(s->>'revision')::int,jsonb_build_object('place','personal','parts',jsonb_build_array(pg_temp.part(s,'Ana I','12000'),pg_temp.part(s,'Iris','12000'))));
  if g->>'spaceId'<>home::text or exists(select 1 from app_private.space_members m join app_private.accounts a on a.id=m.account_id where m.trip_id=casa and a.display_name='Iris') then raise exception 'wrong Personal'; end if;

  -- Cancelled, expired and renewed.
  e:=pg_temp.own(h->>ana::text,home,ana); i:=gen_random_uuid(); t:=pg_temp.key('fin');
  perform app_api.split_open(h->>ana::text,e,i,t,'equal',null,null); perform app_api.split_join(t,pg_temp.key('h'),null,'Iris');
  update app_private.expense_invites set expires_at=clock_timestamp()-interval '1 minute' where id=i;
  perform pg_temp.raises('55000','split_closed',format('select app_api.split_join(%L,%L,null,''Otra'')',t,pg_temp.key('o')));
  if app_api.split_view(t,pg_temp.key('o'),null)->>'closed'<>'expired' or app_api.split_state(h->>ana::text,e)->>'expired'<>'true' then raise exception 'not expired'; end if;
  perform app_api.split_change(h->>ana::text,i,'{"operation":"renew"}'); perform app_api.split_join(t,pg_temp.key('o'),null,'Otra');
  perform app_api.split_change(h->>ana::text,i,'{"operation":"cancel"}');
  if app_api.split_view(t,pg_temp.key('h'),null)<>'{"closed":"cancelled","owner":"Ana I"}' then raise exception 'cancelled link told more'; end if;
  if (select state from app_private.expenses where id=e)<>'active' then raise exception 'cancelling touched the expense'; end if;
  update app_private.expense_invites set closed_at=clock_timestamp()-interval '31 days' where id=i;
  perform app_private.run_maintenance();
  if exists(select 1 from app_private.expense_invites where id=i) or exists(select 1 from app_private.expense_invite_people where name='Otra') then raise exception 'names kept'; end if;
end $$;
do $$ begin
  if has_table_privilege('cusco_bff','app_private.expense_invites','select') or has_table_privilege('cusco_bff','app_private.expense_invite_people','select')
    or has_function_privilege('cusco_bff','app_private.invite_json(app_private.expense_invites,uuid,boolean)','execute') or not has_function_privilege('cusco_bff','app_api.split_view(text,text,text)','execute')
    then raise exception 'wrong permissions'; end if;
end $$;
rollback;
