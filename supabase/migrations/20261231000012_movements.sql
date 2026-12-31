begin;

-- Owner decision (ADR059): expenses and payments are read together, by date and then
-- by when they were entered, so both sides now say when that was.
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('app_api.list_expenses(text)','app_private.expense_view(e.id,settled)||','app_private.expense_view(e.id,settled)||jsonb_build_object(''createdAt'',e.created_at)||'),
    ('app_api.list_expenses(text)','jsonb_build_object(''ledgerId'',t.id)||','jsonb_build_object(''ledgerId'',t.id,''createdAt'',e.created_at)||'),
    ('app_private.payment_ledger_json(uuid,boolean)','jsonb_build_object(''payments'',payments,',
      'jsonb_build_object(''expenses'',(select coalesce(jsonb_agg(value||jsonb_build_object(''createdAt'',(select e.created_at from app_private.expenses e where e.id=(value->>''id'')::uuid)) order by ordinality),''[]''::jsonb) from jsonb_array_elements(base->''expenses'') with ordinality),''payments'',payments,'),
    ('app_private.payment_ledger_json(uuid,boolean)','''appliedOn'',applied_on)','''appliedOn'',applied_on,''createdAt'',recorded_at)'),
    ('app_private.payment_ledger_json(uuid,boolean)','::date) as applied_on,','::date) as applied_on,receipt.created_at as recorded_at,'),
    ('app_private.payment_ledger_json(uuid,boolean)','group by 1,2,3,4,5,6','group by 1,2,3,4,5,6,7'),
    -- Whoever is even in every shared space goes apart from the pending balances.
    ('app_api.space_dashboard(text,date)','from balance where pen<>0 or usd<>0),''[]''::jsonb)','from balance where pen<>0 or usd<>0),''[]''::jsonb),
      ''settled'',coalesce((select jsonb_agg(jsonb_build_object(''id'',even.account_id,''name'',even.display_name,''since'',even.since) order by even.since desc nulls last,even.display_name,even.account_id)
        from (select b.*,app_private.last_payment(account.id,b.account_id) as since from balance b where b.pen=0 and b.usd=0) even),''[]''::jsonb)')
  ) as patches(signature,old_text,new_text)
  loop
    source:=pg_get_functiondef(item.signature::regprocedure);
    if (length(source)-length(replace(source,item.old_text,'')))/length(item.old_text)<>1 then raise exception 'Unexpected definition of % (%)',item.signature,item.old_text; end if;
    execute replace(source,item.old_text,item.new_text);
  end loop;
end $patch$;

/** The date of the last payment that stands between two people, in the spaces they share. */
create function app_private.last_payment(p_one uuid,p_other uuid) returns date
language sql stable set search_path='' as $$
  select max(day) from (
    select coalesce(r.paid_on,(r.created_at at time zone 'America/Lima')::date) as day from app_private.cross_space_settlements r
      where (r.payer_id=p_one and r.receiver_id=p_other) or (r.payer_id=p_other and r.receiver_id=p_one)
    union all
    select e.paid_on from app_private.cross_space_pair(p_one,p_other) s join app_private.bilateral_events e on e.trip_id=s.space_id and e.state='confirmed'
      and ((e.participant_id=s.actor_participant and e.counterparty_id=s.other_participant) or (e.participant_id=s.other_participant and e.counterparty_id=s.actor_participant))
    union all
    select coalesce(g.paid_on,(p.created_at at time zone 'America/Lima')::date) from app_private.cross_space_pair(p_one,p_other) s
      join app_private.payments p on p.trip_id=s.space_id and p.state='confirmed' and p.bilateral_event_id is null
      and ((p.sender_id=s.actor_participant and p.receiver_id=s.other_participant) or (p.sender_id=s.other_participant and p.receiver_id=s.actor_participant))
      left join app_private.group_events g on g.id=p.group_event_id
  ) days;
$$;
revoke all on function app_private.last_payment(uuid,uuid) from public;

/** The spaces two people settle between themselves, with who each one is there. */
create function app_api.person_spaces(p_hash text,p_other uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; result jsonb;
begin
  account:=app_private.require_account(p_hash);
  select jsonb_agg(jsonb_build_object('id',s.space_id,'name',case when t.loose then 'Personal' else s.space_name end,'loose',t.loose,
      'me',s.actor_participant,'other',s.other_participant) order by t.loose,s.space_name,s.space_id) into result
    from app_private.cross_space_pair(account.id,p_other) s join app_private.trip t on t.id=s.space_id;
  if result is null then raise exception using errcode='42501',message='person_forbidden'; end if;
  return result;
end $$;

/** A settlement of the home, space by space. Only for who paid, received or confirmed it. */
create function app_api.cross_space_receipt(p_hash text,p_receipt uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; receipt app_private.cross_space_settlements;
begin
  account:=app_private.require_account(p_hash);
  select * into receipt from app_private.cross_space_settlements where id=p_receipt and account.id in (payer_id,receiver_id,confirmed_by);
  if receipt.id is null then raise exception using errcode='42501',message='receipt_forbidden'; end if;
  return jsonb_build_object('id',receipt.id,'currency',receipt.currency,'amountMinor',trunc(receipt.amount_minor)::text,
    'confirmedBy',(select a.display_name from app_private.accounts a where a.id=receipt.confirmed_by),'createdAt',receipt.created_at,
    -- Positive is what the receiver was owed there.
    'spaces',(select coalesce(jsonb_agg(jsonb_build_object('name',name,'amountMinor',trunc(amount)::text) order by name),'[]'::jsonb) from (
      select case when t.loose then 'Personal' else t.name end as name,
        sum((leg->>'amountMinor')::numeric*case when leg->>'receiverId'=l.participant_id::text then 1 else -1 end) as amount
      from app_private.cross_space_effects f join app_private.trip t on t.id=f.trip_id
      join app_private.space_members m on m.trip_id=t.id and m.account_id=receipt.receiver_id join app_private.access_links l on l.id=m.link_id
      cross join lateral jsonb_array_elements(f.applications) leg
      where f.receipt_id=receipt.id group by t.loose,case when t.loose then null else t.id end,1) part));
end $$;
revoke all on function app_api.person_spaces(text,uuid),app_api.cross_space_receipt(text,uuid) from public;
grant execute on function app_api.person_spaces(text,uuid),app_api.cross_space_receipt(text,uuid) to cusco_bff;
commit;
