// Private recovery data complements the reviewed SQL schema in Git. JSON rows
// remain strings so 18-digit integer/rational fields never pass through Number.
const ident = (value) => '"' + value.replaceAll('"', '""') + '"';
const literal = (value) => "'" + value.replaceAll("'", "''") + "'";
const transient = new Set(["sessions", "rate_limits", "import_commands"]);
export function logicalSnapshotQuery(names, schemaCommit, sequenceNames = []) {
  if (
    !/^[a-f0-9]{40}$/.test(schemaCommit) ||
    [...names, ...sequenceNames].some((name) => !/^[a-z][a-z0-9_]*$/.test(name))
  )
    throw new Error("Invalid recovery schema metadata.");
  const tables = [...names].sort().map((name) => {
    // Retain jobs/results/provenance, but never extend the retention of source
    // cells or unfinished candidates by putting them in a financial backup.
    const record =
      name === "import_jobs"
        ? "to_jsonb(t)||jsonb_build_object('rows','[]'::jsonb)"
        : "to_jsonb(t)";
    const rows = transient.has(name)
      ? "'[]'::text"
      : `(select coalesce(jsonb_agg(${record} order by to_jsonb(t)::text),'[]'::jsonb)::text from app_private.${ident(name)} t)`;
    return `jsonb_build_object('name',${literal(name)},'rowsJson',${rows})`;
  });
  const sequences = [...sequenceNames]
    .sort()
    .map(
      (name) =>
        `jsonb_build_object('name',${literal(name)},'lastValue',(select last_value::text from app_private.${ident(name)}),'isCalled',(select is_called from app_private.${ident(name)}))`,
    );
  return `select jsonb_build_object('format','cusco-private-data-v1','schemaCommit',${literal(schemaCommit)},'tables',jsonb_build_array(${tables.join(",")}), 'sequences',jsonb_build_array(${sequences.join(",")}))::text as snapshot`;
}
export function validateLogicalSnapshot(
  value,
  knownNames,
  knownSequences = [],
) {
  if (
    value?.format !== "cusco-private-data-v1" ||
    !/^[a-f0-9]{40}$/.test(value.schemaCommit) ||
    !Array.isArray(value.tables)
  )
    throw new Error("Invalid private recovery format.");
  const seen = new Set();
  for (const table of value.tables) {
    if (
      !knownNames.includes(table.name) ||
      seen.has(table.name) ||
      typeof table.rowsJson !== "string" ||
      !Array.isArray(JSON.parse(table.rowsJson))
    )
      throw new Error("Invalid private recovery table.");
    seen.add(table.name);
  }
  if (
    seen.size !== knownNames.length ||
    knownNames.some((name) => !seen.has(name))
  )
    throw new Error("Incomplete private recovery tables.");
  if (!Array.isArray(value.sequences))
    throw new Error("Missing sequence recovery metadata.");
  const seenSequences = new Set();
  for (const sequence of value.sequences) {
    if (
      !knownSequences.includes(sequence.name) ||
      seenSequences.has(sequence.name) ||
      typeof sequence.lastValue !== "string" ||
      !/^-?[0-9]{1,19}$/.test(sequence.lastValue) ||
      typeof sequence.isCalled !== "boolean"
    )
      throw new Error("Invalid sequence recovery metadata.");
    seenSequences.add(sequence.name);
  }
  if (
    seenSequences.size !== knownSequences.length ||
    knownSequences.some((name) => !seenSequences.has(name))
  )
    throw new Error("Incomplete private recovery sequences.");
  if (!seen.has("trip") || !seen.has("expenses") || !seen.has("payments"))
    throw new Error("Missing financial recovery tables.");
}
export async function privateTableNames(client) {
  return (
    await client.query(
      "select tablename from pg_tables where schemaname='app_private' order by tablename",
    )
  ).rows.map((row) => row.tablename);
}
export async function privateSequenceNames(client) {
  return (
    await client.query(
      "select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='app_private' and c.relkind='S' order by c.relname",
    )
  ).rows.map((row) => row.relname);
}
export async function captureLogicalSnapshot(client, schemaCommit) {
  return JSON.parse(
    (
      await client.query(
        logicalSnapshotQuery(
          await privateTableNames(client),
          schemaCommit,
          await privateSequenceNames(client),
        ),
      )
    ).rows[0].snapshot,
  );
}
export async function restoreLogicalSnapshotInCi(client, value) {
  const cfg = client.connectionParameters;
  if (
    process.env.CI !== "true" ||
    process.env.GITHUB_ACTIONS !== "true" ||
    process.env.CUSCO_DB_TEST_DISPOSABLE !== "yes" ||
    cfg.database !== "cusco_test" ||
    !["127.0.0.1", "localhost", "::1"].includes(cfg.host)
  )
    throw new Error(
      "Logical restore accepts only the existing disposable CI database.",
    );
  const names = await privateTableNames(client);
  validateLogicalSnapshot(value, names, await privateSequenceNames(client));
  const foreignKeys = (
    await client.query(
      "select r.relname as table_name,c.conname,c.condeferrable,c.condeferred from pg_constraint c join pg_class r on r.oid=c.conrelid join pg_namespace n on n.oid=r.relnamespace where n.nspname='app_private' and c.contype='f' order by r.relname,c.conname",
    )
  ).rows;
  await client.query("begin");
  try {
    for (const fk of foreignKeys)
      await client.query(
        `alter table app_private.${ident(fk.table_name)} alter constraint ${ident(fk.conname)} deferrable initially deferred`,
      );
    await client.query("set constraints all deferred");
    // The copy already has the contacts that this trigger would add again.
    await client.query(
      "alter table app_private.accounts disable trigger contact_of_guest",
    );
    for (const name of names)
      await client.query(`delete from app_private.${ident(name)}`);
    for (const table of value.tables)
      await client.query(
        `insert into app_private.${ident(table.name)} overriding system value select * from jsonb_populate_recordset(null::app_private.${ident(table.name)},$1::jsonb)`,
        [table.rowsJson],
      );
    await client.query("set constraints all immediate");
    await client.query(
      "alter table app_private.accounts enable trigger contact_of_guest",
    );
    for (const fk of foreignKeys)
      await client.query(
        `alter table app_private.${ident(fk.table_name)} alter constraint ${ident(fk.conname)} ${fk.condeferrable ? "deferrable initially " + (fk.condeferred ? "deferred" : "immediate") : "not deferrable"}`,
      );
    for (const sequence of value.sequences)
      await client.query(
        "select pg_catalog.setval($1::regclass,$2::bigint,$3::boolean)",
        [
          `app_private.${ident(sequence.name)}`,
          sequence.lastValue,
          sequence.isCalled,
        ],
      );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}
