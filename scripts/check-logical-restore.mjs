import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Client } from "pg";
import {
  captureLogicalSnapshot,
  restoreLogicalSnapshotInCi,
  validateLogicalSnapshot,
  privateTableNames,
  privateSequenceNames,
} from "./logical-backup.mjs";
if (
  process.env.CI !== "true" ||
  process.env.GITHUB_ACTIONS !== "true" ||
  process.env.CUSCO_DB_TEST_DISPOSABLE !== "yes" ||
  process.env.PGDATABASE !== "cusco_test" ||
  !["127.0.0.1", "localhost", "::1"].includes(process.env.PGHOST ?? "")
)
  throw new Error("Only the existing disposable CI database is accepted.");
const client = new Client({
  host: process.env.PGHOST,
  port: process.env.PGPORT,
  database: process.env.PGDATABASE,
  user: process.env.PGUSER,
  password: process.env.PGPASSWORD,
  ssl: false,
});
let stage = "connect";
try {
  await client.connect();
  stage = "integer fidelity fixture";
  await client.query(
    "create table app_private.logical_restore_probe(id bigint generated always as identity primary key,exact_value bigint not null);alter table app_private.logical_restore_probe enable row level security;insert into app_private.logical_restore_probe(exact_value) values(999999999999999999)",
  );
  const sha = "0".repeat(40);
  stage = "active group recovery fixture";
  await client.query(
    await readFile(
      new URL("../db/tests/group-recovery-fixture.sql", import.meta.url),
      "utf8",
    ),
  );
  const beforeLedger = (
    await client.query(
      "select app_private.payment_ledger_json('00000000-0000-4000-8000-000000000001',true) as ledger",
    )
  ).rows[0].ledger;
  stage = "capture";
  const snapshot = await captureLogicalSnapshot(client, sha);
  assert.ok(
    snapshot.tables
      .find((t) => t.name === "logical_restore_probe")
      .rowsJson.includes("999999999999999999"),
  );
  const names = await privateTableNames(client);
  const sequences = await privateSequenceNames(client);
  validateLogicalSnapshot(snapshot, names, sequences);
  assert.throws(() =>
    validateLogicalSnapshot(
      { ...snapshot, tables: [...snapshot.tables, snapshot.tables[0]] },
      names,
      sequences,
    ),
  );
  assert.throws(() =>
    validateLogicalSnapshot(
      {
        ...snapshot,
        tables: [...snapshot.tables, { name: "unknown_table", rowsJson: "[]" }],
      },
      names,
      sequences,
    ),
  );
  for (const name of names)
    assert.throws(
      () =>
        validateLogicalSnapshot(
          {
            ...snapshot,
            tables: snapshot.tables.filter((t) => t.name !== name),
          },
          names,
          sequences,
        ),
      /Incomplete private recovery tables/,
    );
  for (const name of sequences)
    assert.throws(
      () =>
        validateLogicalSnapshot(
          {
            ...snapshot,
            sequences: snapshot.sequences.filter((s) => s.name !== name),
          },
          names,
          sequences,
        ),
      /Incomplete private recovery sequences/,
    );
  for (const name of ["sessions", "rate_limits", "import_commands"])
    assert.equal(snapshot.tables.find((t) => t.name === name)?.rowsJson, "[]");
  stage = "transactional restore";
  await restoreLogicalSnapshotInCi(client, snapshot);
  stage = "financial and metadata equality";
  assert.deepEqual(await captureLogicalSnapshot(client, sha), snapshot);
  assert.deepEqual(
    (
      await client.query(
        "select app_private.payment_ledger_json('00000000-0000-4000-8000-000000000001',true) as ledger",
      )
    ).rows[0].ledger,
    beforeLedger,
  );
  assert.equal(
    (
      await client.query(
        "select exact_value::text from app_private.logical_restore_probe",
      )
    ).rows[0].exact_value,
    "999999999999999999",
  );
  stage = "release only synthetic group recovery effects";
  await client.query(`do $$
    declare effect record; session_hash text; state jsonb; link_version integer;
    begin
      for effect in
        select e.* from app_private.group_events e
        where e.state='confirmed' and exists(
          select 1 from app_private.participants p
          where p.id=any(e.involved_participants)
            and p.display_name like 'Backup group fixture %'
        ) order by e.created_ledger_version
      loop
        session_hash:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
        select l.version into link_version from app_private.access_links l where l.id=effect.created_by;
        insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at)
          values(effect.trip_id,effect.created_by,session_hash,link_version,clock_timestamp()+interval '1 hour');
        state:=app_api.payment_context(session_hash);
        perform app_api.mutate_group_payment(session_hash,gen_random_uuid(),jsonb_build_object(
          'operation','group-deny','id',effect.id,'expectedPaymentVersion',effect.version,
          'expectedLedgerVersion',state->'ledgerVersion'));
        delete from app_private.sessions s where s.token_hash=session_hash;
      end loop;
      if exists(select 1 from app_private.group_events e where e.state='confirmed' and exists(
        select 1 from app_private.participants p where p.id=any(e.involved_participants)
        and p.display_name like 'Backup group fixture %'))
      then raise exception 'Group logical recovery left active rehearsal effects'; end if;
    end $$`);
  assert.equal(
    (
      await client.query(
        "insert into app_private.logical_restore_probe(exact_value) values(999999999999999998) returning id::text",
      )
    ).rows[0].id,
    "2",
  );
  await client.query("drop table app_private.logical_restore_probe");
  console.log(
    "OK: logical financial recovery preserves exact integers, offsets, cash, history and constraints; transient sources/sessions excluded.",
  );
} catch {
  console.error(
    `Logical private recovery failed at ${stage} (details withheld).`,
  );
  process.exitCode = 1;
} finally {
  await client.end();
}
