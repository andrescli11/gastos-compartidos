-- ADR053: an expense that is only of whoever recorded it can be shared from its
-- form, in Personal or in a space where nobody else takes part.
begin;

-- The corrected expense, as in mutate_expense, and in `to` where it is kept:
-- in Personal, in the same space with its new people, or in a new space. The
-- others are identified by their account. Everything happens, or nothing does.
create function app_api.expense_share(p_hash text,p_key uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor app_private.access_links; account app_private.accounts; origin app_private.trip; e app_private.expenses; saved app_private.idempotency_keys;
  place text:=p_command#>>'{to,place}'; previous text:=current_setting('app.space_id',true); people uuid[]; person uuid; used uuid;
  target uuid; body text; command jsonb; result jsonb; fresh uuid;
begin
  actor:=app_private.require_session(p_hash);
  account:=app_private.require_account(p_hash);
  if p_key is null or jsonb_typeof(p_command) is distinct from 'object' or p_command->>'operation' is distinct from 'update'
    or place is null or place not in ('personal','add','new') or octet_length(p_command::text)>65536
    or jsonb_typeof(p_command->'splits') is distinct from 'array' then raise exception using errcode='22023',message='invalid_share'; end if;
  select * into origin from app_private.trip where id=actor.trip_id for update;
  select * into saved from app_private.idempotency_keys where actor_link_id=actor.id and scope='share' and key=p_key;
  if found then
    if saved.request<>p_command then raise exception using errcode='23505',message='idempotency_conflict'; end if;
    return saved.result;
  end if;
  select * into e from app_private.expenses where id=(p_command->>'id')::uuid and trip_id=origin.id for update;
  if not found or actor.participant_id is null or e.payer_id<>actor.participant_id then raise exception using errcode='42501',message='share_forbidden'; end if;
  if e.state<>'active' or e.version::text is distinct from p_command->>'expectedVersion' then raise exception using errcode='40001',message='expense_version_conflict'; end if;
  if not app_private.whole_expense(e) then raise exception using errcode='55000',message='share_not_individual'; end if;
  -- With more people in the space its own form already shares it.
  if origin.loose or (origin.space_kind='personal' and place<>'personal')
    or (origin.space_kind<>'personal' and (select count(*) from app_private.participants where trip_id=origin.id and active)<>1)
    then raise exception using errcode='55000',message='share_not_alone'; end if;
  select array_agg(distinct v::uuid) into people from (
    select p_command->>'payerId' as v union all select s->>'participantId' from jsonb_array_elements(p_command->'splits') s
    union all select y->>'participantId' from jsonb_array_elements(case when jsonb_typeof(p_command->'payers')='array' then p_command->'payers' else '[]' end) y
  ) ids where v is not null and v::uuid<>actor.participant_id;
  if people is null or account.id=any(people) then raise exception using errcode='22023',message='invalid_share'; end if;

  if place='personal' then select id into strict target from app_private.trip where owner_account_id=account.id and space_kind='personal';
  elsif place='new' then target:=(app_api.space_create(p_hash,p_key,p_command#>>'{to,name}')->>'id')::uuid;
  else target:=origin.id; end if;
  -- In Personal the ledger of the expense receives them.
  if place<>'personal' then perform app_api.space_members_add(p_hash,target,people); end if;
  body:=(select jsonb_object_agg(key,value) from jsonb_each(p_command) where key in ('payerId','splits','payers','items'))::text;
  body:=replace(body,actor.participant_id::text,(app_private.member_link(target,account.id)).participant_id::text);
  if place<>'personal' then
    foreach person in array people loop
      used:=(app_private.member_link(target,person)).participant_id;
      if used is null then raise exception using errcode='22023',message='move_people_missing'; end if;
      body:=replace(body,person::text,used::text);
    end loop;
  end if;
  command:=(p_command-'to')||body::jsonb;
  if place='add' then
    result:=app_api.mutate_expense(p_hash,p_key,command);
  else
    perform app_api.mutate_expense(p_hash,gen_random_uuid(),jsonb_build_object('operation','void','id',e.id,'expectedVersion',e.version));
    -- What the form did not send stays as it was.
    command:=jsonb_strip_nulls(jsonb_build_object('place',e.place,'bank',case when command->>'payerId'=(app_private.member_link(target,account.id)).participant_id::text then e.bank end,
      'nameAuto',e.name_auto and e.description=p_command->>'description'))||(command-'id'-'expectedVersion')||'{"operation":"create"}';
    perform set_config('app.space_id',target::text,true);
    result:=app_api.mutate_expense(p_hash,p_key,command);
    fresh:=(result->>'id')::uuid;
    update app_private.expenses set source=e.source where id=fresh;
    update app_private.expense_revisions set snapshot=app_private.expense_json(fresh) where expense_id=fresh;
    result:=result||jsonb_build_object('source',e.source);
    if target<>origin.id then
      insert into app_private.expense_moves(expense_id,from_expense_id,from_trip_id,moved_by) values(fresh,e.id,origin.id,account.id);
    end if;
    perform set_config('app.space_id',coalesce(previous,''),true);
  end if;
  result:=jsonb_build_object('expense',result,'spaceId',target);
  insert into app_private.idempotency_keys(actor_link_id,scope,key,request,result) values(actor.id,'share',p_key,p_command,result);
  return result;
end $$;
revoke all on function app_api.expense_share(text,uuid,jsonb) from public;
grant execute on function app_api.expense_share(text,uuid,jsonb) to cusco_bff;

commit;
