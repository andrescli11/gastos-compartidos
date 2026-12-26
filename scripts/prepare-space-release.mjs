// Writes the four SQL files used to release ADR033/ADR034 from the Supabase SQL
// editor. They are generated so they always match the reviewed migrations.
// Usage: node scripts/prepare-space-release.mjs <output directory>
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logicalSnapshotQuery } from "./logical-backup.mjs";

const output = process.argv[2];
if (!output) throw new Error("Indica el directorio de salida.");
const root = new URL("../", import.meta.url);
const legacy = "00000000-0000-4000-8000-000000000001";
const migrations = [
  "20261226000000_expense_spaces",
  "20261226000001_cross_space_settlements",
  "20261226000002_guest_delegation",
  "20261226000003_review_fixes",
  "20261226000004_resettle_corrections",
  "20261226000005_resettle_space_payments",
];
// Catalog of production before this release (schema of main c06660f).
const tables =
  "access_audit_events access_links audit_events bilateral_allocations bilateral_audit_events bilateral_events expense_revisions expense_splits expenses group_audit_events group_events idempotency_keys import_commands import_jobs import_saved_rows maintenance_runs participants payment_audit_events payments pin_audit_events pin_credentials rate_limits sessions trip".split(
    " ",
  );
const sequences = ["maintenance_runs_id_seq"];
// Every row of these tables must survive the migration unchanged.
const preserved = tables.filter(
  (name) =>
    !["trip", "sessions", "rate_limits", "import_commands"].includes(name),
);
const quoted = (names) => names.map((name) => `'${name}'`).join(",");
const enabledLogins = `app_private.pin_credentials c join app_private.access_links l on l.id=c.link_id
    left join app_private.participants p on p.id=l.participant_id
    where c.enabled and l.revoked_at is null and (l.expires_at is null or l.expires_at>clock_timestamp())
      and (l.role='admin' or p.active)`;

const check = `-- PASO 1. Solo lectura: no cambia nada.
with installed(step,present) as (values
  ('1 espacios',to_regclass('app_private.accounts') is not null),
  ('2 liquidación entre espacios',to_regclass('app_private.cross_space_settlements') is not null),
  ('3 delegación',to_regproc('app_private.manages_participant') is not null),
  ('4 correcciones de la revisión',to_regproc('app_private.account_for_link') is not null),
  ('5 y 6 volver a liquidar',to_regproc('app_private.published_snapshot') is not null)
), found as (select tablename::text as name from pg_tables where schemaname='app_private')
select * from (
  select 1 as orden,'Migraciones nuevas ya aplicadas' as comprobacion,
    coalesce(string_agg(step,', ' order by step) filter(where present),'ninguna') as resultado,
    case when bool_or(present) then 'DETENERSE' else 'OK' end as estado from installed
  union all
  select 2,'Tablas distintas de las esperadas',coalesce(string_agg(name,', ' order by name),'ninguna'),
    case when count(*)=0 then 'OK' else 'DETENERSE' end from (
      (select name from found except select unnest(array[${quoted(tables)}]))
      union all (select unnest(array[${quoted(tables)}]) except select name from found)) diff
  union all
  select 3,'Participantes activos sin PIN activo',count(*)::text,case when count(*)=0 then 'OK' else 'REVISAR' end
    from app_private.participants person where person.trip_id='${legacy}' and person.active and not exists(
      select 1 from ${enabledLogins} and l.participant_id=person.id)
  union all
  select 4,'Participantes con más de un PIN activo',count(*)::text,case when count(*)=0 then 'OK' else 'REVISAR' end
    from (select l.participant_id from ${enabledLogins} and l.participant_id is not null group by 1 having count(*)>1) twice
  union all
  select 8,'Accesos vigentes con fecha de vencimiento',count(*)::text,case when count(*)=0 then 'OK' else 'REVISAR' end
    from app_private.access_links where revoked_at is null and expires_at is not null
  union all
  select 5,'Administradores con PIN activo',count(*)::text,case when count(*)>0 then 'OK' else 'DETENERSE' end
    from ${enabledLogins} and l.role='admin'
  union all
  select 6,'Pagos pendientes de confirmar',count(*)::text,'INFO' from app_private.payments where state='pending'
  union all
  select 7,'Gastos y pagos registrados',(select count(*) from app_private.expenses)::text||' y '||
    (select count(*) from app_private.payments)::text,'INFO'
) results order by orden;
`;

const commit = execFileSync("git", ["rev-parse", "c06660f"], {
  cwd: root,
  encoding: "utf8",
}).trim();
const backup = `-- PASO 2. Solo lectura. Devuelve una celda con la copia completa de los datos.
-- Contiene nombres e importes: guárdala en un lugar privado, nunca en GitHub ni en un chat.
${logicalSnapshotQuery(tables, commit, sequences)};
`;

const body = migrations
  .map((name) => {
    const sql = readFileSync(
      new URL(`supabase/migrations/${name}.sql`, root),
      "utf8",
    );
    const inner = sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
    if (sql.split(/^(?:begin|commit);$/m).length !== 3)
      throw new Error(`Transacción inesperada en ${name}`);
    return `-- >>> ${name}\n${inner.trim()}\n-- <<< ${name}\n`;
  })
  .join("\n");
const migrate = `-- PASO 3. Aplica las seis migraciones juntas: se aplica todo o no cambia nada.
-- Se cancela sola si cambia un saldo, se altera un registro o alguien pierde el acceso.
begin;
set local lock_timeout='10s';
set local statement_timeout='120s';
do $$ begin
  if to_regclass('app_private.accounts') is not null then raise exception 'DETENIDO: ya hay migraciones nuevas aplicadas'; end if;
end $$;
lock table app_private.expenses,app_private.payments,app_private.pin_credentials,app_private.access_links in share row exclusive mode;

create temp table release_rows(source text,content jsonb) on commit drop;
do $$ declare name text; begin
  foreach name in array array[${quoted(preserved)}] loop
    execute format('insert into release_rows select %L,to_jsonb(t) from app_private.%I t',name,name);
  end loop;
end $$;
create temp table release_balances on commit drop as
with book as materialized (select app_private.group_snapshot_json('${legacy}') as data), edges as (
  select j->>'senderId' as debtor,j->>'receiverId' as creditor,j->>'currency' as currency,(j->>'remainingMinor')::numeric as amount
    from book cross join lateral jsonb_array_elements(data->'positions') j
  union all select j->>'senderId',j->>'receiverId',j->>'currency',(j->>'amountMinor')::numeric
    from book cross join lateral jsonb_array_elements(data->'groupCredits') j
  union all select j->>'receiverId',j->>'senderId',j->>'currency',(j->>'amountMinor')::numeric
    from book cross join lateral jsonb_array_elements(data->'reconciliationRequired') j)
select least(debtor,creditor) as one,greatest(debtor,creditor) as other,currency,
  sum(case when debtor<creditor then amount else -amount end) as net from edges group by 1,2,3;

${body}
do $$ declare name text; lost bigint; added bigint; begin
  foreach name in array array[${quoted(preserved)}] loop
    execute format('select count(*) from (select content from release_rows where source=%L except select to_jsonb(t)-''reviewed_credits'' from app_private.%I t) x',name,name) into lost;
    if lost>0 then raise exception 'CANCELADO: cambiaron registros de %',name; end if;
    execute format('select (select count(*) from app_private.%I)-(select count(*) from release_rows where source=%L)',name,name) into added;
    if added<>0 and name not in ('participants','access_links') then raise exception 'CANCELADO: aparecieron registros en %',name; end if;
  end loop;
  if exists(
    with after_edges as (
      select least(sender_id,receiver_id)::text as one,greatest(sender_id,receiver_id)::text as other,currency,
        sum(case when sender_id<receiver_id then amount else -amount end) as net
      from app_private.space_balance_edges('${legacy}') group by 1,2,3)
    select 1 from release_balances b full join after_edges a using(one,other,currency)
    where coalesce(a.net,0)<>coalesce(b.net,0)) then raise exception 'CANCELADO: cambió un saldo'; end if;
  if exists(select 1 from ${enabledLogins} and app_private.account_for_link(l) is null)
    then raise exception 'CANCELADO: un PIN activo quedaría sin cuenta'; end if;
end $$;

do $$ begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    insert into supabase_migrations.schema_migrations(version,name) values
${migrations.map((name) => `      ('${name.slice(0, 14)}','${name.slice(15)}')`).join(",\n")}
    on conflict do nothing;
  end if;
end $$;
commit;
select 'LISTO: migraciones aplicadas y saldos sin cambios' as resultado;
`;

const verify = `-- PASO 4. Solo lectura: confirma el resultado.
select * from (
  select 1 as orden,'Personas con cuenta y acceso' as comprobacion,count(*)::text as resultado,
    case when count(*)=(select count(*) from ${enabledLogins}) then 'OK' else 'REVISAR' end as estado
    from app_private.accounts where login_link_id is not null
  union all
  select 2,'Espacios personales',count(*)::text,
    case when count(*)=(select count(*) from app_private.accounts where login_link_id is not null) then 'OK' else 'REVISAR' end
    from app_private.trip where space_kind='personal'
  union all
  select 3,'Tablas privadas sin protección RLS',count(*)::text,case when count(*)=0 then 'OK' else 'DETENERSE' end
    from pg_class where relnamespace='app_private'::regnamespace and relkind='r' and not relrowsecurity
  union all
  select 4,'Funciones de la app abiertas al público',count(*)::text,case when count(*)=0 then 'OK' else 'DETENERSE' end
    from pg_proc f where f.pronamespace in ('app_api'::regnamespace,'app_private'::regnamespace)
      and has_function_privilege('anon',f.oid,'execute') and has_schema_privilege('anon',f.pronamespace,'usage')
  union all
  select 5,'Gastos y pagos registrados',(select count(*) from app_private.expenses)::text||' y '||
    (select count(*) from app_private.payments)::text,'Comparar con el paso 1'
) results order by orden;
`;

mkdirSync(output, { recursive: true });
for (const [name, content] of [
  ["1-comprobar.sql", check],
  ["2-respaldo.sql", backup],
  ["3-migrar.sql", migrate],
  ["4-verificar.sql", verify],
])
  writeFileSync(join(output, name), content);
console.log("Archivos generados:", output);
