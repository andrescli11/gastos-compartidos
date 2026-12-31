begin;

-- Owner decision (ADR057): the link to choose a PIN lasts as long as the
-- invitation of a contact. It still works once and a new one closes the earlier.
-- Links already created keep the time they had.
do $patch$
declare source text:=pg_get_functiondef('app_api.user_pin_link(text,uuid,text)'::regprocedure); old_text constant text:='interval ''24 hours''';
begin
  if (length(source)-length(replace(source,old_text,'')))/length(old_text)<>1 then raise exception 'Unexpected definition of user_pin_link'; end if;
  execute replace(source,old_text,'interval ''7 days''');
end $patch$;
commit;
