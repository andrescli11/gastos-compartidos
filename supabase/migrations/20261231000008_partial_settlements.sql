begin;

-- Owner decision (ADR055): settling with a person may be for less than the whole
-- balance. `amountMinor` is the money that changed hands; without it, everything.
-- What each one paid for the other is offset in full, as always, and the money
-- covers the oldest expenses first. The rest stays as an ordinary balance.
-- As before, each replacement must match once or everything is rolled back.
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('app_api.mutate_bilateral_payment(text,uuid,jsonb)',
     'if p_command->>''operation''=''deny'' and exists(',
     'if p_command ? ''amountMinor'' then
  if p_command->>''operation'' is distinct from ''settle'' or p_command->>''kind'' is distinct from ''net''
   or jsonb_typeof(p_command->''amountMinor'') is distinct from ''string'' or p_command->>''amountMinor'' !~ ''^[1-9][0-9]{0,13}$''
   or jsonb_typeof(p_command->''expectedAmountMinor'') is distinct from ''string'' or p_command->>''expectedAmountMinor'' !~ ''^[1-9][0-9]{0,13}$''
   or (p_command->>''amountMinor'')::numeric>(p_command->>''expectedAmountMinor'')::numeric then raise exception using errcode=''22023'',message=''invalid_payment_command''; end if;
 end if;
 if p_command->>''operation''=''deny'' and exists('),
    -- Both compare the reviewed balance with the current one before this.
    ('app_private.mutate_group_core(text,uuid,jsonb,text)','''paidOn'',''expectedLedgerVersion'',''expectedAmountMinor'']','''paidOn'',''expectedLedgerVersion'',''expectedAmountMinor'',''amountMinor'']'),
    ('app_private.mutate_group_core(text,uuid,jsonb,text)','if amount>99999999999999 then',
     'if p_command ? ''amountMinor'' then
    if not(p_command ? ''expectedAmountMinor'') or (p_command->>''amountMinor'')::numeric not between 1 and amount then raise exception using errcode=''22023'',message=''invalid_payment_command''; end if;
    amount:=(p_command->>''amountMinor'')::numeric;
   end if;
   if amount>99999999999999 then'),
    ('app_private.mutate_bilateral_payment_v1(text,uuid,jsonb)','''kind'',''expenseId'',''paidOn'',''expectedLedgerVersion'']','''kind'',''expenseId'',''paidOn'',''expectedLedgerVersion'',''amountMinor'']'),
    ('app_private.mutate_bilateral_payment_v1(text,uuid,jsonb)','amount numeric; take numeric; left_offset numeric;','amount numeric; take numeric; left_offset numeric; left_cash numeric;'),
    ('app_private.mutate_bilateral_payment_v1(text,uuid,jsonb)','cash:=abs(forward-reverse);',
     'cash:=abs(forward-reverse);
  if p_command ? ''amountMinor'' then
   if kind<>''net'' or (p_command->>''amountMinor'')::numeric not between 1 and cash then raise exception using errcode=''22023'',message=''invalid_payment_command''; end if;
   cash:=(p_command->>''amountMinor'')::numeric;
  end if;
  left_cash:=cash;'),
    ('app_private.mutate_bilateral_payment_v1(text,uuid,jsonb)','if amount>take then','amount:=least(amount-take,left_cash);
    if amount>0 then
     left_cash:=left_cash-amount;'),
    ('app_private.mutate_bilateral_payment_v1(text,uuid,jsonb)','''component'',''cash'',''amountMinor'',(amount-take)::text','''component'',''cash'',''amountMinor'',amount::text'),
    ('app_private.mutate_bilateral_payment_v1(text,uuid,jsonb)','jsonb_build_object(''expenseId'',pos->>''expenseId'',''amountMinor'',(amount-take)::text)','jsonb_build_object(''expenseId'',pos->>''expenseId'',''amountMinor'',amount::text)')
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
