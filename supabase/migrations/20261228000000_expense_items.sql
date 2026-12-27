begin;

-- ADR039: an expense may keep its items and who pays each one. The money is
-- still decided by expense_splits; the items explain it and never replace it.
alter table app_private.expenses add column items jsonb;

-- Every item is well formed, they add up to the total and only name people who
-- share the expense. Without people an item is shared in proportion (a tip) or,
-- when no item has any, the list is only informative.
create function app_private.valid_items(p_items jsonb,p_amount bigint,p_splits jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare item jsonb; total numeric:=0; named jsonb:='[]'; sharing jsonb;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 100 then return false; end if;
  select coalesce(jsonb_agg(lower(s->>'participantId')),'[]') into sharing from jsonb_array_elements(p_splits) s;
  for item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(item) is distinct from 'object'
      or exists(select 1 from jsonb_object_keys(item) k where k not in ('name','amountMinor','participantIds'))
      or jsonb_typeof(item->'name') is distinct from 'string' or length(btrim(item->>'name'))=0 or length(item->>'name')>120
      or jsonb_typeof(item->'amountMinor') is distinct from 'string' or (item->>'amountMinor') !~ '^-?[1-9][0-9]{0,13}$'
      or jsonb_typeof(item->'participantIds') is distinct from 'array' then return false; end if;
    if jsonb_array_length(item->'participantIds')>0 then
      if (item->>'amountMinor') like '-%'
        or exists(select 1 from jsonb_array_elements(item->'participantIds') p where jsonb_typeof(p)<>'string' or not sharing ? lower(p#>>'{}'))
        or (select count(distinct lower(p)) from jsonb_array_elements_text(item->'participantIds') p)<>jsonb_array_length(item->'participantIds')
        then return false; end if;
      named:=named||(select jsonb_agg(lower(p)) from jsonb_array_elements_text(item->'participantIds') p);
    end if;
    total:=total+(item->>'amountMinor')::numeric;
  end loop;
  return total=p_amount and (jsonb_array_length(named)=0 or named @> sharing);
end $$;
revoke all on function app_private.valid_items(jsonb,bigint,jsonb) from public;

-- Every replacement must match exactly once: if a deployed definition differs
-- from the reviewed one, the whole migration aborts without changes.
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('app_private.expense_json(uuid)',
     'from app_private.expense_splits s where s.expense_id=e.id))',
     'from app_private.expense_splits s where s.expense_id=e.id))||case when e.items is null then ''{}''::jsonb else jsonb_build_object(''items'',e.items) end'),
    ('app_api.mutate_expense(text,uuid,jsonb)',
     '''amountMinor'',''currency'',''splits'')) then',
     '''amountMinor'',''currency'',''splits'',''items'')) then'),
    ('app_api.mutate_expense(text,uuid,jsonb)',
     'if v_sum <> v_amount then raise exception using errcode=''23514'',message=''split_total_mismatch''; end if;',
     'if v_sum <> v_amount then raise exception using errcode=''23514'',message=''split_total_mismatch''; end if;
    if jsonb_typeof(p_command->''items'')<>''null'' and not app_private.valid_items(p_command->''items'',v_amount,p_command->''splits'') then
      raise exception using errcode=''22023'',message=''invalid_items''; end if;'),
    ('app_api.mutate_expense(text,uuid,jsonb)',
     'spent_on,amount_minor,currency,created_by,updated_by)',
     'spent_on,amount_minor,currency,items,created_by,updated_by)'),
    ('app_api.mutate_expense(text,uuid,jsonb)',
     'v_date,v_amount,v_currency,v_actor.id,v_actor.id)',
     'v_date,v_amount,v_currency,nullif(p_command->''items'',''null''::jsonb),v_actor.id,v_actor.id)'),
    ('app_api.mutate_expense(text,uuid,jsonb)',
     'amount_minor=v_amount,currency=v_currency,version=version+1',
     'amount_minor=v_amount,currency=v_currency,items=nullif(p_command->''items'',''null''::jsonb),version=version+1'),
    ('app_private.import_rows(jsonb,jsonb)',
     '''warnings'',''duplicateExpenseIds'')) then',
     '''warnings'',''duplicateExpenseIds'',''items'')) then'),
    ('app_private.import_rows(jsonb,jsonb)',
     'or jsonb_typeof(r->''keepBoth'') is distinct from ''boolean'' then',
     'or jsonb_typeof(r->''keepBoth'') is distinct from ''boolean''
   or (r ? ''items'' and (jsonb_typeof(r->''items'') is distinct from ''array'' or jsonb_array_length(r->''items'')>100)) then'),
    ('app_api.mutate_import(text,uuid,jsonb)',
     '''currency'',r->''currency'',''splits'',r->''splits'');',
     '''currency'',r->''currency'',''splits'',r->''splits'')||case when r ? ''items'' then jsonb_build_object(''items'',r->''items'') else ''{}''::jsonb end;')
  ) as patches(target,old_text,new_text)
  loop
    source:=pg_get_functiondef(item.target::regprocedure);
    if (length(source)-length(replace(source,item.old_text,'')))/length(item.old_text)<>1 then
      raise exception 'Unexpected definition of %',item.target;
    end if;
    execute replace(source,item.old_text,item.new_text);
  end loop;
end $patch$;
commit;
