import assert from "node:assert/strict";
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
  stage = "capture";
  const snapshot = await captureLogicalSnapshot(client, sha);
  assert.ok(
    snapshot.tables
      .find((t) => t.name === "logical_restore_probe")
      .rowsJson.includes("999999999999999999"),
  );
  const names = await privateTableNames(client);
  validateLogicalSnapshot(snapshot, names, await privateSequenceNames(client));
  assert.throws(() =>
    validateLogicalSnapshot(
      { ...snapshot, tables: [...snapshot.tables, snapshot.tables[0]] },
      names,
    ),
  );
  assert.throws(() =>
    validateLogicalSnapshot(
      {
        ...snapshot,
        tables: [...snapshot.tables, { name: "unknown_table", rowsJson: "[]" }],
      },
      names,
    ),
  );
  for (const name of ["sessions", "rate_limits", "import_commands"])
    assert.equal(snapshot.tables.find((t) => t.name === name)?.rowsJson, "[]");
  stage = "transactional restore";
  await restoreLogicalSnapshotInCi(client, snapshot);
  stage = "financial and metadata equality";
  assert.deepEqual(await captureLogicalSnapshot(client, sha), snapshot);
  assert.equal(
    (
      await client.query(
        "select exact_value::text from app_private.logical_restore_probe",
      )
    ).rows[0].exact_value,
    "999999999999999999",
  );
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
