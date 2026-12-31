begin;

-- Owner decision (ADR058): the joint settlement of the home says when the money
-- was received, as the payments of a space do. Empty means the day it is recorded.
alter table app_private.cross_space_settlements add column paid_on date
  check (paid_on between date '2000-01-01' and date '2100-12-31');

do $patch$
declare item record; source text;
begin
  -- The same function with one more value; the earlier one now calls it.
  source:=pg_get_functiondef('app_api.cross_space_confirm(text,uuid,text,uuid,jsonb)'::regprocedure);
  for item in select * from (values
    ('p_key uuid, p_review jsonb)','p_key uuid, p_review jsonb, p_paid_on date)'),
    ('if p_key is null or p_review is null','if p_paid_on not between date ''2000-01-01'' and date ''2100-12-31'' then raise exception using errcode=''22023'',message=''invalid_payment_date''; end if;
  if p_key is null or p_review is null'),
    ('or previous.currency<>p_currency','or previous.currency<>p_currency or previous.paid_on is distinct from p_paid_on'),
    ('allocations,idempotency_key,confirmed_by)','allocations,idempotency_key,confirmed_by,paid_on)'),
    ('reviewed,p_key,account.id) returning','reviewed,p_key,account.id,p_paid_on) returning')
  ) as patches(old_text,new_text)
  loop
    if (length(source)-length(replace(source,item.old_text,'')))/length(item.old_text)<>1 then raise exception 'Unexpected definition of cross_space_confirm (%)',item.old_text; end if;
    source:=replace(source,item.old_text,item.new_text);
  end loop;
  execute source;
  source:=pg_get_functiondef('app_private.payment_ledger_json(uuid,boolean)'::regprocedure);
  if (length(source)-length(replace(source,'(receipt.created_at at time zone ''America/Lima'')::date as applied_on','')))/length('(receipt.created_at at time zone ''America/Lima'')::date as applied_on')<>1 then raise exception 'Unexpected definition of payment_ledger_json'; end if;
  execute replace(source,'(receipt.created_at at time zone ''America/Lima'')::date as applied_on','coalesce(receipt.paid_on,(receipt.created_at at time zone ''America/Lima'')::date) as applied_on');
end $patch$;
create or replace function app_api.cross_space_confirm(p_hash text,p_other uuid,p_currency text,p_key uuid,p_review jsonb) returns jsonb
language sql security definer set search_path='' as $$ select app_api.cross_space_confirm(p_hash,p_other,p_currency,p_key,p_review,null::date); $$;
revoke all on function app_api.cross_space_confirm(text,uuid,text,uuid,jsonb,date) from public;
grant execute on function app_api.cross_space_confirm(text,uuid,text,uuid,jsonb,date) to cusco_bff;
commit;
