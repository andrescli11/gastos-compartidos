begin;
-- ADR043: how each space settles. «pair»: each debt with whoever paid. «group»:
-- everything is netted and only the resulting transfers are owed. It changes
-- what is shown and offered, never an expense, a payment or a position.
alter table app_private.trip add column balance_type text not null default 'pair' check (balance_type in ('pair','group'));

create function app_api.space_balance_type(p_hash text,p_space uuid,p_type text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts;
begin
  account:=app_private.require_account(p_hash);
  if p_type is null or p_type not in ('pair','group') then raise exception using errcode='22023',message='invalid_balance_type'; end if;
  perform 1 from app_private.trip where id=p_space and space_kind='shared' and not loose for update;
  if not found or app_private.space_role(p_space,account.id) is distinct from 'creator' then
    raise exception using errcode='42501',message='space_forbidden'; end if;
  update app_private.trip set balance_type=p_type where id=p_space;
  return jsonb_build_object('balanceType',p_type);
end $$;

create function app_api.space_create_with(p_hash text,p_key uuid,p_name text,p_people uuid[],p_type text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  result:=app_api.space_create_with(p_hash,p_key,p_name,p_people);
  perform app_api.space_balance_type(p_hash,(result->>'id')::uuid,p_type);
  return result;
end $$;

-- Paying all the spaces with somebody at once leaves out the netted ones: there
-- the debt with that person is not the one to pay.
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('app_private.cross_space_pair(uuid,uuid)','where m.account_id=p_actor and p_actor<>p_other','where t.balance_type=''pair'' and m.account_id=p_actor and p_actor<>p_other'),
    ('app_api.space_dashboard(text,date)','cross join lateral app_private.space_balance_edges(m.id) leg','join app_private.trip kind on kind.id=m.id and kind.balance_type=''pair'' cross join lateral app_private.space_balance_edges(m.id) leg'),
    ('app_api.space_dashboard(text,date)','''kind'',space_kind,','''kind'',space_kind,''balanceType'',(select x.balance_type from app_private.trip x where x.id=member.id),')
  ) as patches(target,old_text,new_text)
  loop
    source:=pg_get_functiondef(item.target::regprocedure);
    if (length(source)-length(replace(source,item.old_text,'')))/length(item.old_text)<>1 then
      raise exception 'Unexpected definition of %: %',item.target,left(item.old_text,60);
    end if;
    execute replace(source,item.old_text,item.new_text);
  end loop;
end $patch$;

revoke all on function app_api.space_balance_type(text,uuid,text),app_api.space_create_with(text,uuid,text,uuid[],text) from public;
grant execute on function app_api.space_balance_type(text,uuid,text),app_api.space_create_with(text,uuid,text,uuid[],text) to cusco_bff;
commit;
