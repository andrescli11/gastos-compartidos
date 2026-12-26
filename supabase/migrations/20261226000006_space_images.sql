-- ADR035: one small private image per space. The browser sends a reduced JPEG;
-- only the creator changes it and only members can read it.
create table app_private.space_images (
  trip_id uuid primary key references app_private.trip(id),
  version uuid not null default gen_random_uuid(),
  image bytea not null check (octet_length(image) between 4 and 65536 and substring(image from 1 for 3)='\xffd8ff'::bytea)
);
alter table app_private.space_images enable row level security;

create function app_api.space_image_set(p_hash text,p_space uuid,p_image bytea) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; saved uuid;
begin
  account:=app_private.require_account(p_hash);
  perform 1 from app_private.trip where id=p_space and owner_account_id=account.id for no key update;
  if not found then raise exception using errcode='42501',message='space_forbidden'; end if;
  if p_image is null then
    delete from app_private.space_images where trip_id=p_space;
  elsif octet_length(p_image) not between 4 and 65536 or substring(p_image from 1 for 3)<>'\xffd8ff'::bytea then
    raise exception using errcode='22023',message='invalid_image';
  else
    insert into app_private.space_images(trip_id,image) values(p_space,p_image)
      on conflict(trip_id) do update set image=excluded.image,
        version=case when app_private.space_images.image=excluded.image then app_private.space_images.version else excluded.version end
      returning version into saved;
  end if;
  return jsonb_build_object('image',saved);
end $$;

create function app_api.space_image(p_hash text,p_space uuid) returns bytea
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts;
begin
  account:=app_private.require_account(p_hash);
  if not exists(select 1 from app_private.space_members m join app_private.trip t on t.id=m.trip_id
    join app_private.access_links l on l.id=m.link_id left join app_private.participants p on p.id=l.participant_id
    where m.account_id=account.id and m.trip_id=p_space and l.revoked_at is null
      and (l.expires_at is null or l.expires_at>clock_timestamp()) and (l.role='admin' or p.active)
      and (t.space_kind='shared' or t.owner_account_id=account.id))
    then raise exception using errcode='42501',message='space_forbidden'; end if;
  return (select image from app_private.space_images where trip_id=p_space);
end $$;

-- The dashboard only carries the version; it must match the reviewed definition.
do $patch$
declare source text:=pg_get_functiondef('app_api.space_dashboard(text,date)'::regprocedure);
  old_text constant text:='''owner'',coalesce(owner_account_id=account.id,false)';
begin
  if (length(source)-length(replace(source,old_text,'')))/length(old_text)<>1 then
    raise exception 'Unexpected definition of space_dashboard';
  end if;
  execute replace(source,old_text,old_text||',''image'',(select i.version from app_private.space_images i where i.trip_id=member.id)');
end $patch$;

revoke all on app_private.space_images from public,cusco_bff;
revoke all on function app_api.space_image_set(text,uuid,bytea),app_api.space_image(text,uuid) from public;
grant execute on function app_api.space_image_set(text,uuid,bytea),app_api.space_image(text,uuid) to cusco_bff;
