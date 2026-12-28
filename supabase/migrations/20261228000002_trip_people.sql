begin;
-- Adding people to Adiós Yacolino must not repeat them: whoever already has a
-- login keeps it, and the link of the new membership never receives a PIN.
-- The administrator's own membership is not a participant.
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('app_api.list_pin_users(text)','and (l.role=''admin'' or p.active);',
     'and (l.role=''admin'' or p.active)
  and (c.link_id is not null or not exists(select 1 from app_private.space_members m join app_private.accounts a on a.id=m.account_id
    where m.link_id=l.id and a.login_link_id is not null and a.login_link_id<>l.id));'),
    ('app_api.space_people(text,uuid)','from app_private.accounts a left join app_private.space_members m',
     'from (select * from app_private.accounts x where not exists(select 1 from app_private.space_members o
      join app_private.access_links l on l.id=o.link_id where o.trip_id=p_space and o.account_id=x.id and l.role=''admin'')) a
    left join app_private.space_members m')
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
