-- Server-side encrypted copies supplement PIN verifiers; plaintext never enters SQL.
-- Source applied after pins.sql. Generate a reviewed migration with Supabase CLI.
begin;
alter table app_private.pin_credentials add column encrypted_pin text
 check (encrypted_pin is null or encrypted_pin ~ '^gcm1\$[A-Za-z0-9_-]{16}\$[A-Za-z0-9_-]{4}\$[A-Za-z0-9_-]{22}$');

-- Legacy reset/disable functions remain safe: any credential identity change
-- clears the previous copy before a new wrapper can install its matching copy.
create function app_private.clear_stale_pin_copy() returns trigger
language plpgsql set search_path='' as $$
begin
 if new.verifier is distinct from old.verifier
  or new.version is distinct from old.version
  or new.enabled is distinct from old.enabled then
  new.encrypted_pin:=null;
 end if;
 return new;
end $$;
create trigger clear_stale_pin_copy before update on app_private.pin_credentials
 for each row execute function app_private.clear_stale_pin_copy();

create function app_api.manage_pin_with_copy(
 p_session_hash text,p_key uuid,p_id uuid,p_expected integer,
 p_operation text,p_verifier text,p_encrypted_pin text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor app_private.access_links; result jsonb;
begin
 -- Capture identity before manage_pin may invalidate the administrator's own
 -- session. Never try to re-authorize that now-invalid session after mutation.
 actor:=app_private.require_session(p_session_hash);
 if actor.role<>'admin' then raise exception using errcode='42501',message='admin_required'; end if;
 if (p_operation='set' and (p_encrypted_pin is null
   or p_encrypted_pin !~ '^gcm1\$[A-Za-z0-9_-]{16}\$[A-Za-z0-9_-]{4}\$[A-Za-z0-9_-]{22}$'))
   or (p_operation='disable' and p_encrypted_pin is not null) then
  raise exception using errcode='22023',message='invalid_pin_copy';
 end if;
 -- The existing command includes the deterministic verifier, NOT randomized
 -- encryption. Replays with a fresh nonce must not conflict or replace a copy.
 result:=app_api.manage_pin(p_session_hash,p_key,p_id,p_expected,p_operation,p_verifier);
 if p_operation='set' then
  update app_private.pin_credentials c set encrypted_pin=p_encrypted_pin
   from app_private.access_links l
   where c.link_id=p_id and l.id=c.link_id and l.trip_id=actor.trip_id
    and c.version=p_expected+1 and c.verifier=p_verifier and c.enabled
    and c.encrypted_pin is null;
 end if;
 return result;
end $$;

create function app_api.exchange_pin_with_copy(
 p_id uuid,p_version integer,p_link_version integer,p_verifier text,
 p_session_hash text,p_encrypted_pin text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare link app_private.access_links; credential app_private.pin_credentials; result jsonb;
begin
 if p_encrypted_pin is null
  or p_encrypted_pin !~ '^gcm1\$[A-Za-z0-9_-]{16}\$[A-Za-z0-9_-]{4}\$[A-Za-z0-9_-]{22}$' then
  raise exception using errcode='22023',message='invalid_pin_copy';
 end if;
 if p_version is null or p_version<1 or p_link_version is null or p_link_version<1
  or p_verifier is null or p_verifier !~ '^scrypt1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$'
  or p_session_hash is null or p_session_hash !~ '^[0-9a-f]{64}$' then
  raise exception using errcode='28000',message='invalid_pin';
 end if;
 -- Preserve lock order link -> participant -> credential. Take UPDATE on the
 -- credential immediately: upgrading two concurrent SHARE locks would deadlock.
 select * into link from app_private.access_links where id=p_id for share;
 if not found or link.revoked_at is not null or link.version<>p_link_version
  or (link.expires_at is not null and link.expires_at<=clock_timestamp()) then
  raise exception using errcode='28000',message='invalid_pin';
 end if;
 if link.role='participant' then
  perform 1 from app_private.participants where id=link.participant_id and trip_id=link.trip_id and active for share;
  if not found then raise exception using errcode='28000',message='invalid_pin'; end if;
 end if;
 select * into credential from app_private.pin_credentials where link_id=p_id for update;
 if not found or not credential.enabled or credential.version<>p_version
  or credential.verifier is distinct from p_verifier then
  raise exception using errcode='28000',message='invalid_pin';
 end if;
 -- Reuse the original session/audit behavior under the locks already held.
 -- The copy and the login either both commit or neither does.
 result:=app_api.exchange_pin(p_id,p_version,p_link_version,p_verifier,p_session_hash);
 update app_private.pin_credentials set encrypted_pin=p_encrypted_pin
  where link_id=p_id and version=p_version and verifier=p_verifier
   and enabled and encrypted_pin is null;
 return result;
end $$;

create function app_api.export_pin_credentials(p_session_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor app_private.access_links; result jsonb;
begin
 actor:=app_private.require_session(p_session_hash);
 if actor.role<>'admin' then raise exception using errcode='42501',message='admin_required'; end if;
 -- Only the BFF may decrypt. NULL copies are deliberately included so an
 -- incomplete workbook cannot silently omit accounts that have never logged in.
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',l.id,'displayName',case when l.role='admin' then 'Administrador' else p.display_name end,
   'role',l.role,'version',c.version,'verifier',c.verifier,'encryptedPin',c.encrypted_pin)
   order by l.role desc,p.display_name,l.id),'[]'::jsonb)
 into result
 from app_private.access_links l join app_private.pin_credentials c on c.link_id=l.id
 left join app_private.participants p on p.id=l.participant_id and p.trip_id=l.trip_id
 where l.trip_id=actor.trip_id and c.enabled and l.revoked_at is null
  and (l.expires_at is null or l.expires_at>clock_timestamp())
  and (l.role='admin' or p.active);
 return result;
end $$;

create or replace function app_api.list_pin_users(p_session_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor app_private.access_links; result jsonb;
begin
 actor:=app_private.require_session(p_session_hash);
 if actor.role<>'admin' then raise exception using errcode='42501',message='admin_required'; end if;
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',l.id,'displayName',case when l.role='admin' then 'Administrador' else p.display_name end,
   'role',l.role,'version',coalesce(c.version,0),'pinEnabled',coalesce(c.enabled,false),
   'hasPin',c.link_id is not null,'own',l.id=actor.id,
   'hasExportCopy',coalesce(c.enabled,false) and c.encrypted_pin is not null)
   order by l.role desc,p.display_name,l.id),'[]'::jsonb)
 into result from app_private.access_links l
 left join app_private.pin_credentials c on c.link_id=l.id
 left join app_private.participants p on p.id=l.participant_id and p.trip_id=l.trip_id
 where l.trip_id=actor.trip_id and l.revoked_at is null
  and (l.expires_at is null or l.expires_at>clock_timestamp()) and (l.role='admin' or p.active);
 return result;
end $$;

-- No new table access and no public/anonymous/authenticated grants.
revoke all on function app_private.clear_stale_pin_copy(),
 app_api.manage_pin_with_copy(text,uuid,uuid,integer,text,text,text),
 app_api.exchange_pin_with_copy(uuid,integer,integer,text,text,text),
 app_api.export_pin_credentials(text),app_api.list_pin_users(text) from public,cusco_bff;
grant execute on function app_api.manage_pin_with_copy(text,uuid,uuid,integer,text,text,text),
 app_api.exchange_pin_with_copy(uuid,integer,integer,text,text,text),
 app_api.export_pin_credentials(text),app_api.list_pin_users(text) to cusco_bff;
commit;
