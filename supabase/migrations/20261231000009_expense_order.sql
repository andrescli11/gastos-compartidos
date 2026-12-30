begin;

-- Owner decision (ADR056): expenses go by their date and, within a day, by when
-- they were entered in the app. The time of a bank receipt is not considered.
create function app_private.expense_order(p_expense uuid) returns timestamptz[]
language sql stable set search_path='' as $$
  select array[spent_on::timestamp at time zone 'UTC',created_at] from app_private.expenses where id=p_expense;
$$;
revoke execute on function app_private.expense_order(uuid) from public;

-- Oldest first. Only for what is shown and for new payments between two people:
-- `group_snapshot_json` replays every earlier net payment over its own order, and
-- another one could move balances that are already settled.
create function app_private.by_entry(p_positions jsonb) returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(value order by app_private.expense_order((value->>'expenseId')::uuid),value->>'expenseId',ordinality),'[]'::jsonb)
  from jsonb_array_elements(p_positions) with ordinality;
$$;
revoke execute on function app_private.by_entry(jsonb) from public;

-- Several expenses saved at once also keep the order in which they were saved.
alter table app_private.expenses alter column created_at set default clock_timestamp(),alter column updated_at set default clock_timestamp();

-- As before, each replacement must match once or everything is rolled back.
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('app_api.list_expenses(text)','order by spent_on desc,id)','order by app_private.expense_order(id) desc,id)'),
    ('app_api.month_expenses(text,date)','order by e.spent_on desc,e.id)','order by app_private.expense_order(e.id) desc,e.id)'),
    ('app_api.space_dashboard(text,date)','order by spent_on desc,id) from own_expenses','order by app_private.expense_order(id) desc,id) from own_expenses'),
    ('app_api.cover_options(text,uuid,text)','order by e.spent_on desc,e.id,','order by app_private.expense_order(e.id) desc,e.id,'),
    ('app_private.cross_space_plan(uuid,uuid,text)','order by o.spent_on desc nulls last,o.id,','order by app_private.expense_order(o.id) desc nulls last,o.id,'),
    ('app_private.settlement_positions_json(uuid)','select app_private.group_snapshot_json(p_trip)-''groupApplications''-''groupCredits''-''groupCycles''-''edges'';',
     'select jsonb_set(s,''{positions}'',app_private.by_entry(s->''positions''))-''groupApplications''-''groupCredits''-''groupCycles''-''edges'' from app_private.group_snapshot_json(p_trip) s;'),
    ('app_private.payment_ledger_json(uuid,boolean)','app_private.published_snapshot(snapshot)','app_private.published_snapshot(jsonb_set(snapshot,''{positions}'',app_private.by_entry(snapshot->''positions'')))')
  ) as patches(target,old_text,new_text)
  loop
    source:=pg_get_functiondef(item.target::regprocedure);
    if (length(source)-length(replace(source,item.old_text,'')))/length(item.old_text)<>1 then
      raise exception 'Unexpected definition of % (%)',item.target,left(item.old_text,60);
    end if;
    execute replace(source,item.old_text,item.new_text);
  end loop;
end $patch$;
commit;
