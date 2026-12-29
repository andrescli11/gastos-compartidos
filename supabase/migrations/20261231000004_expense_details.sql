-- ADR050: what the bank wrote, the place and the name of an expense, apart.
begin;

alter table app_private.expenses
  add column place text check (length(btrim(place)) between 1 and 120),
  -- The app suggested the name; nobody wrote it.
  add column name_auto boolean not null default false,
  -- Private: concept, recipient, note, time, method and operation.
  add column bank jsonb;

create function app_private.valid_bank(p_bank jsonb) returns boolean
language sql immutable set search_path='' as $$
  select jsonb_typeof(p_bank)='object' and p_bank<>'{}'::jsonb and not exists(select 1 from jsonb_each(p_bank) f where
    jsonb_typeof(f.value)<>'string' or length(btrim(f.value#>>'{}'))=0
    or length(f.value#>>'{}')>coalesce(case f.key when 'concept' then 240 when 'recipient' then 160 when 'note' then 240
      when 'time' then 5 when 'method' then 40 when 'operation' then 40 end,0)
    or (f.key='time' and f.value#>>'{}' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
    -- A card or an account is never stored.
    or (f.key<>'operation' and f.value#>>'{}' ~ '[0-9]([ -]?[0-9]){11}'));
$$;
alter table app_private.expenses add constraint expenses_bank_check check (bank is null or app_private.valid_bank(bank));

-- Names that are the text of the bank also become its concept. They stay as names.
update app_private.expenses set bank=jsonb_build_object('concept',btrim(description))
  where (description ~ '[A-Z]{3}' and description !~ '[a-záéíóúñ]' and length(btrim(description))>=8 or description ~* '^(izi|niubiz|culqi|mercadopago|pyu|dlc|paypal) ?\*')
    and app_private.valid_bank(jsonb_build_object('concept',btrim(description)));

-- Who recorded an expense, also after it was moved by somebody else.
create function app_private.expense_author(p_expense uuid) returns uuid
language sql stable set search_path='' as $$
  with recursive origin(id) as (select p_expense union select v.from_expense_id from app_private.expense_moves v join origin o on v.expense_id=o.id)
  select m.account_id from origin o join app_private.expenses e on e.id=o.id join app_private.space_members m on m.link_id=e.created_by
    where not exists(select 1 from app_private.expense_moves v where v.expense_id=o.id) limit 1;
$$;
-- Only for whoever paid or recorded it.
create function app_private.bank_note(p_expense uuid,p_account uuid) returns jsonb
language sql stable set search_path='' as $$
  select coalesce((select jsonb_build_object('bank',e.bank) from app_private.expenses e where e.id=p_expense and e.bank is not null and p_account is not null
    and (app_private.participant_account(e.payer_id)=p_account or app_private.expense_author(e.id)=p_account)),'{}'::jsonb);
$$;

-- The private history keeps what every shared copy leaves out.
create function app_private.keep_bank() returns trigger
language plpgsql set search_path='' as $$
begin
  new.snapshot:=(new.snapshot-'bank')||coalesce((select jsonb_build_object('bank',e.bank) from app_private.expenses e where e.id=new.expense_id and e.bank is not null),'{}'::jsonb);
  return new;
end $$;
create trigger expense_revision_bank before insert or update on app_private.expense_revisions
  for each row execute function app_private.keep_bank();

-- An admin who manages the draft of somebody else does not read it either.
create function app_private.import_json_for(p_id uuid,p_participant uuid) returns jsonb
language sql stable set search_path='' as $$
  select case when j.owner_participant_id is not distinct from p_participant then v.job
    else v.job||jsonb_build_object('rows',(select coalesce(jsonb_agg(r.value-'bank' order by r.ordinality),'[]'::jsonb) from jsonb_array_elements(v.job->'rows') with ordinality r)) end
  from app_private.import_jobs j cross join lateral (select app_private.import_json(j.id) as job) v where j.id=p_id;
$$;

-- What an account already knows of its own expenses, to recognize the next one.
create function app_api.expense_hints(p_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts;
begin
  account:=app_private.require_account(p_hash);
  return (select coalesce(jsonb_agg(jsonb_build_object('place',h.place,'concept',h.bank->'concept','recipient',h.bank->'recipient',
      'name',case when h.name_auto or h.description=h.bank->>'concept' then null else h.description end) order by h.spent_on desc,h.created_at desc),'[]'::jsonb)
    from (select e.* from app_private.space_members m join app_private.access_links l on l.id=m.link_id join app_private.expenses e on e.trip_id=m.trip_id
      where m.account_id=account.id and e.state='active' and (e.place is not null or e.bank is not null)
        and (e.payer_id=l.participant_id or app_private.expense_author(e.id)=account.id)
      order by e.spent_on desc,e.created_at desc limit 500) h);
end $$;

-- Every replacement must match the reviewed definition exactly once.
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('app_private.expense_json(uuid)','jsonb_build_object(''items'',e.items) end',
      'jsonb_build_object(''items'',e.items) end'||chr(10)||'    ||jsonb_strip_nulls(jsonb_build_object(''place'',e.place,''nameAuto'',nullif(e.name_auto,false)))'),
    ('app_api.list_expenses(text)','app_private.expense_view(e.id,settled)||','app_private.expense_view(e.id,settled)||app_private.bank_note(e.id,reader)||'),
    ('app_api.list_expenses(text)','||jsonb_build_object(''ledgerId'',t.id)||','||jsonb_build_object(''ledgerId'',t.id)||app_private.bank_note(e.id,reader)||'),
    ('app_api.month_expenses(text,date)','app_private.move_note(e.id,account.id)||','app_private.move_note(e.id,account.id)||app_private.bank_note(e.id,account.id)||'),
    ('app_api.mutate_expense(text,uuid,jsonb)','''splits'',''items'')) then','''splits'',''items'',''place'',''nameAuto'',''bank'')) then'),
    ('app_api.mutate_expense(text,uuid,jsonb)','v_sum numeric := 0;','v_sum numeric := 0; v_reader uuid;'),
    ('app_api.mutate_expense(text,uuid,jsonb)','  v_op := p_command->>''operation'';','  select account_id into v_reader from app_private.space_members where link_id=v_actor.id;'||chr(10)||'  v_op := p_command->>''operation'';'),
    ('app_api.mutate_expense(text,uuid,jsonb)','message=''invalid_items''; end if;','message=''invalid_items''; end if;
    if (jsonb_typeof(p_command->''place'')<>''null'' and (jsonb_typeof(p_command->''place'')<>''string'' or length(btrim(p_command->>''place'')) not between 1 and 120))
      or (p_command ? ''nameAuto'' and jsonb_typeof(p_command->''nameAuto'')<>''boolean'')
      or (jsonb_typeof(p_command->''bank'')<>''null'' and not app_private.valid_bank(p_command->''bank'')) then
      raise exception using errcode=''22023'',message=''invalid_details''; end if;
    -- Nobody replaces what they cannot read.
    if v_op=''update'' and p_command ? ''bank'' and v_existing.bank is not null and app_private.bank_note(v_id,v_reader)=''{}''::jsonb then
      raise exception using errcode=''42501'',message=''expense_forbidden''; end if;'),
    ('app_api.mutate_expense(text,uuid,jsonb)','currency,items,created_by,updated_by)','currency,items,place,name_auto,bank,created_by,updated_by)'),
    ('app_api.mutate_expense(text,uuid,jsonb)','v_currency,nullif(p_command->''items'',''null''::jsonb),v_actor.id',
      'v_currency,nullif(p_command->''items'',''null''::jsonb),p_command->>''place'',coalesce((p_command->>''nameAuto'')::boolean,false),nullif(p_command->''bank'',''null''::jsonb),v_actor.id'),
    -- What is left out stays, except the bank data of whoever no longer is the payer.
    ('app_api.mutate_expense(text,uuid,jsonb)','items=nullif(p_command->''items'',''null''::jsonb),version=version+1','items=nullif(p_command->''items'',''null''::jsonb),
        place=case when p_command ? ''place'' then p_command->>''place'' else place end,
        name_auto=case when p_command ? ''nameAuto'' then (p_command->>''nameAuto'')::boolean else name_auto and description=v_description end,
        bank=case when p_command ? ''bank'' then nullif(p_command->''bank'',''null''::jsonb) when payer_id=v_payer then bank end,version=version+1'),
    ('app_api.mutate_expense(text,uuid,jsonb)','  update app_private.trip set ledger_version=ledger_version+1 where id=v_actor.trip_id;',
      '  update app_private.trip set ledger_version=ledger_version+1 where id=v_actor.trip_id;'||chr(10)||'  v_result:=v_result||app_private.bank_note(v_id,v_reader);'),
    ('app_private.move_expenses(text,uuid,jsonb,uuid,uuid[])','update app_private.expenses set source=e.source where id=saved and source<>e.source;',
      'update app_private.expenses set source=e.source,place=e.place,name_auto=e.name_auto,bank=e.bank where id=saved;'),
    -- The same operation number is the same expense, even with another date.
    ('app_private.import_duplicates(uuid,jsonb)','and e.spent_on::text=p_row->>''spentOn''','and (e.spent_on::text=p_row->>''spentOn'' or e.bank->>''operation''=p_row#>>''{bank,operation}'')'),
    ('app_private.import_rows(jsonb,jsonb)','''duplicateExpenseIds'',''items'')) then','''duplicateExpenseIds'',''items'',''place'',''nameAuto'',''bank'')) then'),
    ('app_private.import_rows(jsonb,jsonb)','jsonb_array_length(r->''items'')>100)) then','jsonb_array_length(r->''items'')>100))
   or (r ? ''place'' and (jsonb_typeof(r->''place'')<>''string'' or length(btrim(r->>''place'')) not between 1 and 120))
   or (r ? ''nameAuto'' and jsonb_typeof(r->''nameAuto'')<>''boolean'') or (r ? ''bank'' and not app_private.valid_bank(r->''bank'')) then'),
    ('app_api.mutate_import(text,uuid,jsonb)','jsonb_build_object(''items'',r->''items'') else ''{}''::jsonb end;',
      'jsonb_build_object(''items'',r->''items'') else ''{}''::jsonb end||(select coalesce(jsonb_object_agg(key,value),''{}''::jsonb) from jsonb_each(r) where key in (''place'',''nameAuto'',''bank''));'),
    ('app_api.mutate_import(text,uuid,jsonb)','r:=r||jsonb_build_object(''selected'',false,','r:=(r-''bank'')||jsonb_build_object(''selected'',false,'),
    ('app_api.mutate_import(text,uuid,jsonb)','return jsonb_build_object(''job'',app_private.import_json(j.id));','return jsonb_build_object(''job'',app_private.import_json_for(j.id,a.participant_id));'),
    ('app_api.mutate_import(text,uuid,jsonb)','result:=jsonb_build_object(''job'',app_private.import_json(j.id));','result:=jsonb_build_object(''job'',app_private.import_json_for(j.id,a.participant_id));'),
    ('app_api.list_imports(text,uuid)','return jsonb_build_object(''job'',app_private.import_json(j.id));','return jsonb_build_object(''job'',app_private.import_json_for(j.id,a.participant_id));')
  ) v(name,old,new) loop
    source:=pg_get_functiondef(item.name::regprocedure);
    if (length(source)-length(replace(source,item.old,'')))<>length(item.old) then raise exception 'Unexpected definition of %: %',item.name,item.old; end if;
    execute replace(source,item.old,item.new);
  end loop;
end $patch$;

revoke all on function app_private.valid_bank(jsonb),app_private.expense_author(uuid),app_private.bank_note(uuid,uuid),app_private.keep_bank(),
  app_private.import_json_for(uuid,uuid),app_api.expense_hints(text) from public;
grant execute on function app_api.expense_hints(text) to cusco_bff;

commit;
