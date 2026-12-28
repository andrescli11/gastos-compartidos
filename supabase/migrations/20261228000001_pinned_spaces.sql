begin;
-- ADR040: each account pins its own spaces; the other members are not affected.
alter table app_private.space_members add column pinned_at timestamptz;

create function app_api.space_pin(p_hash text,p_space uuid,p_pinned boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts;
begin
  account:=app_private.require_account(p_hash);
  if p_pinned is null then raise exception using errcode='22023',message='invalid_pin'; end if;
  -- A retry keeps its place among the pinned ones.
  update app_private.space_members m
    set pinned_at=case when p_pinned then coalesce(m.pinned_at,clock_timestamp()) end
    from app_private.trip t,app_private.access_links l
    where m.account_id=account.id and m.trip_id=p_space and t.id=m.trip_id and l.id=m.link_id
      and not t.loose and l.revoked_at is null and (l.expires_at is null or l.expires_at>clock_timestamp())
      and (l.role='admin' or exists(select 1 from app_private.participants p where p.id=l.participant_id and p.active))
      and (t.space_kind='shared' or t.owner_account_id=account.id);
  if not found then raise exception using errcode='42501',message='space_forbidden'; end if;
  return jsonb_build_object('pinned',p_pinned);
end $$;

-- The texts must match the reviewed definition.
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('t.owner_account_id,l.participant_id','t.owner_account_id,l.participant_id,m.pinned_at'),
    ('''owner'',coalesce(owner_account_id=account.id,false)','''owner'',coalesce(owner_account_id=account.id,false),''pinned'',pinned_at is not null'),
    ('order by (space_kind=''personal'') desc','order by pinned_at nulls last,(space_kind=''personal'') desc')
  ) as patches(old_text,new_text)
  loop
    source:=pg_get_functiondef('app_api.space_dashboard(text,date)'::regprocedure);
    if (length(source)-length(replace(source,item.old_text,'')))/length(item.old_text)<>1 then
      raise exception 'Unexpected definition of space_dashboard';
    end if;
    execute replace(source,item.old_text,item.new_text);
  end loop;
end $patch$;

revoke all on function app_api.space_pin(text,uuid,boolean) from public;
grant execute on function app_api.space_pin(text,uuid,boolean) to cusco_bff;
commit;
