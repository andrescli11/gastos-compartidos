-- Users, contacts and invitations. Run in the disposable database.
begin;
do $$
declare
  legacy constant uuid:='00000000-0000-4000-8000-000000000001'; v1 text:='scrypt1$'||repeat('a',22)||'$'||repeat('b',86); v2 text:='scrypt1$'||repeat('c',22)||'$'||repeat('d',86);
  admin_link uuid; admin_account uuid; admin_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  ana uuid:=gen_random_uuid(); beto uuid:=gen_random_uuid(); zoe uuid:=gen_random_uuid(); inigo uuid:=gen_random_uuid(); link uuid:=gen_random_uuid();
  t text[]:=array(select md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text) from generate_series(1,20)); r jsonb; ana_account uuid; beto_account uuid; space uuid; loose uuid; attempt text; n integer; key uuid:=gen_random_uuid();
begin
  if app_private.username_from('Íñigo  Peña Ríos')<>'inigo_pena' or app_private.username_from('Ana María Ríos Paz')<>'ana_rios' or app_private.username_from('李')<>'usuario'
    then raise exception 'wrong username'; end if;
  insert into app_private.access_links(trip_id,role,token_hash) values(legacy,'admin',t[1]) returning id into admin_link;
  insert into app_private.accounts(display_name,login_link_id,username) values('Admin de prueba',admin_link,'admin_prueba') returning id into admin_account;
  insert into app_private.space_members values(admin_account,legacy,admin_link);
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values(legacy,admin_link,admin_hash,1,clock_timestamp()+interval '1 hour');

  -- Creating users.
  r:=app_api.user_create(admin_hash,ana,'Ana Ríos','ana_rios','+51900000101',v1);
  if r->>'id'<>ana::text or app_api.user_create(admin_hash,ana,'Ana Ríos','ana_rios','+51900000101',v1)->>'id'<>ana::text then raise exception 'not created or not repeatable: %',r; end if;
  r:=app_api.user_create(admin_hash,beto,'Ana Ríos','ana_rios','+51900000102',v1);
  if r->>'taken'<>'username' or r->>'suggestion'<>'ana_rios2' then raise exception 'username repeated: %',r; end if;
  if app_api.user_create(admin_hash,beto,'Beto Sol','beto_sol','+51900000101',v1)->>'taken'<>'phone' then raise exception 'phone repeated'; end if;
  perform app_api.user_create(admin_hash,beto,'Beto Sol','beto_sol','+51900000102',v1);
  if (select count(*) from app_private.trip t join app_private.access_links l on l.trip_id=t.id where t.space_kind='personal' and l.id in (ana,beto))<>2 then raise exception 'a user has no Personal space'; end if;
  select id into ana_account from app_private.accounts where login_link_id=ana; select id into beto_account from app_private.accounts where login_link_id=beto;

  -- The initial PIN opens nothing but the change.
  r:=app_api.login_begin(null,'+51900000101',t[2]);
  if r->>'id'<>ana::text or r#>>'{credential,verifier}'<>v1 then raise exception 'not found by phone: %',r; end if;
  r:=app_api.login_finish(ana,1,1,v1,t[3],t[4]);
  if r<>'{"change":true}' then raise exception 'the initial PIN opened a session: %',r; end if;
  begin perform app_api.contact_list(t[3]); raise exception 'session before the change'; exception when invalid_authorization_specification then null; end;
  r:=app_api.invitation(t[4]);
  if r->>'kind'<>'pin' or r->>'phone'<>'+51900000101' or r->>'needsPhone'<>'false' then raise exception 'wrong ticket: %',r; end if;
  if app_api.pin_choose(t[4],beto,null,v2,t[3])->>'invalid'<>'true' then raise exception 'ticket for another person'; end if;
  if app_api.pin_choose(t[4],ana,null,v2,t[3])->>'username'<>'ana_rios' then raise exception 'PIN not chosen'; end if;
  if app_api.pin_choose(t[4],ana,null,v2,t[5])->>'invalid'<>'true' then raise exception 'ticket used twice'; end if;
  begin perform app_api.login_finish(ana,1,1,v1,t[5],t[6]); raise exception 'the old PIN still works'; exception when invalid_authorization_specification then null; end;
  if app_api.login_finish(ana,2,2,v2,t[5],t[6])->>'name'<>'Ana Ríos' then raise exception 'the new PIN fails'; end if;
  update app_private.pin_credentials set initial_until=clock_timestamp()-interval '1 second' where link_id=beto;
  if app_api.login_finish(beto,1,1,v1,t[6],t[7])->>'expired'<>'true' or exists(select 1 from app_private.sessions where token_hash=t[6]) then raise exception 'the initial PIN did not expire'; end if;

  -- Five attempts, the same for somebody who does not exist.
  foreach attempt in array array['ana_rios','nadie_existe'] loop
    for n in 1..5 loop
      r:=app_api.login_begin(attempt,null,t[8]);
      if r ? 'lockedSeconds' or (r->>'last')::boolean<>(n=5) then raise exception 'wrong attempt %: %',n,r; end if;
    end loop;
    if (app_api.login_begin(attempt,null,t[8])->>'lockedSeconds')::integer not between 890 and 900 then raise exception 'not locked'; end if;
  end loop;
  -- By phone it is the same person, so it is locked too.
  if not app_api.login_begin(null,'+51900000101',t[9]) ? 'lockedSeconds' then raise exception 'the phone avoided the lock'; end if;
  update app_private.login_attempts set locked_until=clock_timestamp()-interval '1 second';
  if (app_api.login_begin('ana_rios',null,t[8])->>'last')::boolean then raise exception 'the lock did not restart the count'; end if;

  -- Contacts are private and cannot be guessed.
  if app_api.contact_save(t[5],zoe,'Zoé Luna','+51900000104')->>'id'<>zoe::text then raise exception 'contact not saved'; end if;
  perform app_api.contact_save(t[5],zoe,'Zoé Luna','+51900000104');
  if app_api.contact_save(t[5],inigo,'Íñigo Sol','+51900000104')->>'taken'<>'phone' then raise exception 'contact repeated'; end if;
  perform app_api.contact_save(t[5],inigo,'Íñigo Sol',null);
  begin perform app_api.contact_save(t[5],beto_account,'Beto',null); raise exception 'a user was added by their id'; exception when insufficient_privilege then null; end;
  if jsonb_array_length(app_api.contact_list(t[5]))<>2 then raise exception 'wrong contacts: %',app_api.contact_list(t[5]); end if;
  -- Created with people, all or none.
  begin perform app_api.space_create_with(t[5],gen_random_uuid(),'No debe existir',array[zoe,beto_account]); raise exception 'a stranger was added'; exception when insufficient_privilege then null; end;
  if exists(select 1 from app_private.trip where name='No debe existir') then raise exception 'half created'; end if;
  space:=(app_api.space_create_with(t[5],key,'Casa de la playa',array[zoe,inigo])->>'id')::uuid;
  if (app_api.space_create_with(t[5],key,'Casa de la playa',array[zoe,inigo])->>'id')::uuid<>space or (select count(*) from app_private.space_members where trip_id=space)<>3 then raise exception 'wrong members'; end if;
  -- A name of the address book is the same person in a one-off expense.
  loose:=(app_api.loose_people(t[5],array['zoé luna','Gala Paz'])->>'space')::uuid;
  if not exists(select 1 from app_private.space_members where trip_id=loose and account_id=zoe) or (select count(*) from app_private.accounts where display_name='Zoé Luna')<>1 then raise exception 'the contact was repeated'; end if;
  if not app_api.contact_list(t[5]) @> '[{"name":"Gala Paz","state":"none"}]' then raise exception 'a new name is not a contact'; end if;
  perform app_api.loose_unnamed(t[5],2);
  if app_api.contact_list(t[5])::text like '%Persona %' then raise exception 'unnamed people are contacts'; end if;
  perform app_api.contact_save(t[5],inigo,'Íñigo Paz',null);
  if not exists(select 1 from app_private.participants where trip_id=space and display_name='Íñigo Paz') then raise exception 'renamed only in the list'; end if;

  -- Invitation: only the latest link, once, and the identity stays.
  perform app_api.contact_invite(t[5],zoe,t[10]); perform app_api.contact_invite(t[5],zoe,t[11]);
  if app_api.invitation(t[10]) is not null then raise exception 'the replaced link still works'; end if;
  r:=app_api.invitation(t[11]);
  if r->>'inviter'<>'Ana Ríos' or r->'spaces'<>'["Casa de la playa"]' or r->>'phone'<>'+51900000104' then raise exception 'wrong invitation: %',r; end if;
  if not app_api.contact_list(t[5]) @> '[{"name":"Zoé Luna","state":"invited"}]' then raise exception 'not shown as invited'; end if;
  if app_api.pin_choose(t[11],link,null,v1,t[12])->>'invalid'<>'true' then raise exception 'an invitation changed a PIN'; end if;
  if app_api.invitation_register(t[11],link,'Zoé Luna','ana_rios','+51900000104',v1,t[12])->>'taken'<>'username' then raise exception 'username repeated on registering'; end if;
  if app_api.invitation_register(t[11],link,'Zoé Luna','zoe_luna','+51900000104',v1,t[12])->>'username'<>'zoe_luna' then raise exception 'not registered'; end if;
  if (select count(*) from app_private.trip t join app_private.access_links l on l.trip_id=t.id where t.space_kind='personal' and l.id =link)<>1 then raise exception 'a user has no Personal space'; end if;
  if app_api.invitation_register(t[11],gen_random_uuid(),'Otra','otra_mas','+51900000105',v1,t[13])->>'invalid'<>'true' or app_api.invitation(t[11]) is not null then raise exception 'invitation used twice'; end if;
  r:=app_api.space_dashboard(t[12],'2026-12-01');
  if not r->'spaces' @> jsonb_build_array(jsonb_build_object('id',space)) or r->'spaces' @> jsonb_build_array(jsonb_build_object('id',loose)) then raise exception 'wrong spaces for the new user: %',r->'spaces'; end if;
  if app_private.manages_guest(space,ana_account,zoe) or not app_private.manages_guest(space,ana_account,inigo) or not app_private.manages_guest(loose,ana_account,zoe) then raise exception 'wrong delegation'; end if;
  if not app_api.contact_list(t[12]) @> '[{"name":"Ana Ríos","state":"linked","phone":null}]' then raise exception 'the phone of who invites was shown'; end if;
  begin perform app_api.contact_invite(t[5],zoe,t[14]); raise exception 'a user was invited'; exception when insufficient_privilege then null; end;

  -- Somebody who already had a user takes the place of the contact.
  perform app_api.user_pin_link(admin_hash,beto,t[14]);
  if app_api.pin_choose(t[14],beto,null,v2,t[15])->>'username'<>'beto_sol' then raise exception 'the link did not give the access back'; end if;
  perform app_api.contact_invite(t[5],inigo,t[16]);
  if app_api.invitation_link(t[5],t[16])->>'own'<>'true' then raise exception 'accepted by who invites'; end if;
  if app_api.invitation_link(t[15],t[16])->>'linked'<>'true' or app_api.invitation_link(t[12],t[16])->>'invalid'<>'true' then raise exception 'not linked once'; end if;
  if (select count(*) from app_private.space_members where trip_id=space)<>3 or not exists(select 1 from app_private.space_members where trip_id=space and account_id=beto_account)
    or not app_api.contact_list(t[5]) @> jsonb_build_array(jsonb_build_object('id',beto_account,'name','Íñigo Paz','state','linked')) then raise exception 'the place was not taken'; end if;

  -- Expired and disabled.
  perform app_api.contact_save(t[5],link,'Inés Paz',null); perform app_api.contact_invite(t[5],link,t[17]);
  update app_private.invitations set expires_at=clock_timestamp()-interval '1 second' where token_hash=t[17];
  if app_api.invitation(t[17]) is not null or app_api.invitation_register(t[17],gen_random_uuid(),'Inés Paz','ines_paz','+51900000106',v1,t[18])->>'invalid'<>'true' then raise exception 'expired link accepted'; end if;
  perform app_api.user_pin_link(admin_hash,beto,t[18]); perform app_api.user_disable(admin_hash,beto);
  if app_api.invitation(t[18]) is not null then raise exception 'a disabled user kept a link'; end if;
  begin perform app_api.contact_list(t[15]); raise exception 'a disabled user kept the session'; exception when invalid_authorization_specification then null; end;
  if app_api.login_begin('beto_sol',null,t[8])->'credential'<>'null'::jsonb then raise exception 'a disabled user can log in'; end if;
  begin perform app_api.user_disable(admin_hash,admin_link); raise exception 'own access disabled'; exception when insufficient_privilege then null; end;
  if app_api.user_edit(admin_hash,ana,'ana_paz','+51900000102')->>'taken'<>'phone' or app_api.user_edit(admin_hash,ana,'ana_paz','+51900000109')->>'ok'<>'true' then raise exception 'wrong edit'; end if;
  foreach attempt in array array[format('select app_api.user_list(%L)',t[5]),format('select app_api.user_create(%L,%L,''X y'',''x_yz'',''+51900000110'',%L)',t[5],gen_random_uuid(),v1),
    format('select app_api.user_edit(%L,%L,''zz_top'',null)',t[5],ana),format('select app_api.user_pin_link(%L,%L,%L)',t[5],admin_link,t[19]),format('select app_api.user_disable(%L,%L)',t[5],beto)] loop
    begin execute attempt; raise exception 'only the administrator: %',attempt; exception when insufficient_privilege then null; end;
  end loop;
  if has_table_privilege('cusco_bff','app_private.contacts','SELECT') or has_table_privilege('cusco_bff','app_private.invitations','SELECT')
    or has_function_privilege('anon','app_api.invitation(text)','EXECUTE') or has_function_privilege('cusco_bff','app_private.open_session(uuid,text)','EXECUTE') then raise exception 'unsafe permissions'; end if;
end $$;
rollback;
