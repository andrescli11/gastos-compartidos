import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { Client } from "pg";
if (
  process.env.CI !== "true" ||
  process.env.GITHUB_ACTIONS !== "true" ||
  process.env.CUSCO_DB_TEST_DISPOSABLE !== "yes" ||
  process.env.PGDATABASE !== "cusco_test" ||
  !["127.0.0.1", "localhost", "::1"].includes(process.env.PGHOST ?? "")
)
  throw Error(
    "Group concurrency accepts only the existing disposable loopback CI database.",
  );
const config = {
  host: process.env.PGHOST,
  port: process.env.PGPORT,
  database: process.env.PGDATABASE,
  user: process.env.PGUSER,
  password: process.env.PGPASSWORD,
  ssl: false,
  connectionTimeoutMillis: 5000,
  statement_timeout: 15000,
};
async function connect() {
  const c = new Client(config);
  await c.connect();
  return c;
}
const owner = await connect();
const trip = "00000000-0000-4000-8000-000000000001";
const people = [randomUUID(), randomUUID(), randomUUID()];
const actors = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const hashes = actors.map(() => randomBytes(32).toString("hex"));
const admin = 3;
let stage = "fixture setup";
async function operation(actor, key, command, name = "mutate_group_payment") {
  const c = await connect();
  try {
    await c.query("begin");
    await c.query("set local role cusco_bff");
    const r = await c.query(
      `select app_api.${name}($1::text,$2::uuid,$3::jsonb) result`,
      [hashes[actor], key, JSON.stringify(command)],
    );
    await c.query("commit");
    return { ok: true, result: r.rows[0].result };
  } catch (e) {
    await c.query("rollback");
    return { ok: false, code: e.code };
  } finally {
    await c.end();
  }
}
async function snapshot() {
  const c = await connect();
  try {
    await c.query("begin");
    await c.query("set local role cusco_bff");
    const r = await c.query("select app_api.payment_context($1::text) result", [
      hashes[admin],
    ]);
    await c.query("commit");
    return r.rows[0].result;
  } finally {
    await c.end();
  }
}
async function expense(payer, debtor, amount) {
  const r = await operation(
    admin,
    randomUUID(),
    {
      operation: "create",
      payerId: people[payer],
      description: "Disposable group concurrency fixture",
      spentOn: "2026-01-01",
      amountMinor: amount,
      currency: "PEN",
      splits: [{ participantId: people[debtor], amountMinor: amount }],
    },
    "mutate_expense",
  );
  assert.ok(r.ok, "create isolated group obligation");
  return r.result;
}
const ownEvents = (s) =>
  s.groupEvents.filter((e) =>
    e.involvedParticipants.some((id) => people.includes(id)),
  );
async function deny(event) {
  const state = await snapshot();
  const r = await operation(admin, randomUUID(), {
    operation: "group-deny",
    id: event.id,
    expectedPaymentVersion: event.version,
    expectedLedgerVersion: state.ledgerVersion,
  });
  assert.ok(r.ok, "deny only this concurrency fixture event");
}
async function cleanup() {
  for (const event of ownEvents(await snapshot()).filter(
    (e) => e.state === "confirmed",
  ))
    await deny(event);
}
try {
  await owner.query("begin");
  for (let i = 0; i < 3; i++)
    await owner.query(
      "insert into app_private.participants(id,trip_id,display_name) values($1,$2,$3)",
      [people[i], trip, `Group concurrency fixture ${i}`],
    );
  for (let i = 0; i < 4; i++) {
    await owner.query(
      "insert into app_private.access_links(id,trip_id,participant_id,role,token_hash) values($1,$2,$3,$4,$5)",
      [
        actors[i],
        trip,
        i < 3 ? people[i] : null,
        i < 3 ? "participant" : "admin",
        randomBytes(32).toString("hex"),
      ],
    );
    await owner.query(
      "insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values($1,$2,$3,1,clock_timestamp()+interval '1 hour')",
      [trip, actors[i], hashes[i]],
    );
  }
  await owner.query("commit");
  let state = await snapshot();
  assert.ok(
    (
      await operation(
        admin,
        randomUUID(),
        {
          operation: "configure",
          mode: "separate",
          expectedLedgerVersion: state.ledgerVersion,
        },
        "mutate_payment",
      )
    ).ok,
    "choose separate currency fixture mode",
  );
  await expense(1, 0, "100");
  await expense(2, 1, "100");
  state = await snapshot();
  stage = "same-key concurrent group registration";
  const command = {
    operation: "group-settle",
    senderId: people[0],
    receiverId: people[2],
    currency: "PEN",
    amountMinor: "60",
    expectedLedgerVersion: state.ledgerVersion,
  };
  const key = randomUUID();
  const duplicates = await Promise.all([
    operation(0, key, command),
    operation(0, key, command),
  ]);
  assert.ok(
    duplicates.every((r) => r.ok),
    "same-key concurrent group registration succeeds idempotently",
  );
  assert.deepEqual(duplicates[0].result, duplicates[1].result);
  state = await snapshot();
  assert.equal(ownEvents(state).length, 1);
  const first = ownEvents(state)[0];
  assert.equal(first.amountMinor, "60");
  stage = "sender and receiver race against one version";
  const remaining = {
    ...command,
    amountMinor: "40",
    expectedLedgerVersion: state.ledgerVersion,
  };
  const settles = await Promise.all([
    operation(0, randomUUID(), remaining),
    operation(2, randomUUID(), remaining),
  ]);
  assert.equal(
    settles.filter((r) => r.ok).length,
    1,
    "sender/receiver race records one actual payment",
  );
  assert.equal(settles.find((r) => !r.ok).code, "40001");
  state = await snapshot();
  const second = ownEvents(state).find((e) => e.id !== first.id);
  assert.equal(second.amountMinor, "40");
  await deny(second);
  state = await snapshot();
  stage = "payment versus denial race";
  const race = await Promise.all([
    operation(0, randomUUID(), {
      ...remaining,
      expectedLedgerVersion: state.ledgerVersion,
    }),
    operation(2, randomUUID(), {
      operation: "group-deny",
      id: first.id,
      expectedPaymentVersion: 1,
      expectedLedgerVersion: state.ledgerVersion,
    }),
  ]);
  assert.equal(
    race.filter((r) => r.ok).length,
    1,
    "a registration and denial reviewed on the same ledger cannot both commit",
  );
  assert.equal(race.find((r) => !r.ok).code, "40001");
  state = await snapshot();
  assert.equal(
    state.payments.filter(
      (p) =>
        p.groupEventId && ownEvents(state).some((e) => e.id === p.groupEventId),
    ).length,
    ownEvents(state).filter((e) => e.amountMinor !== "0").length,
    "every actual cash row has exactly one event",
  );
  await cleanup();
  stage = "zero-cash consolidation versus configuration race";
  await expense(0, 2, "100");
  state = await snapshot();
  const target =
    state.configuration.mode === "separate"
      ? { mode: "consolidated", rateNumerator: "1", rateDenominator: "1" }
      : { mode: "separate" };
  const configuration = await Promise.all([
    operation(0, randomUUID(), {
      operation: "group-consolidate",
      currency: "PEN",
      expectedLedgerVersion: state.ledgerVersion,
    }),
    operation(
      admin,
      randomUUID(),
      {
        operation: "configure",
        ...target,
        expectedLedgerVersion: state.ledgerVersion,
      },
      "mutate_payment",
    ),
  ]);
  assert.equal(
    configuration.filter((r) => r.ok).length,
    1,
    "zero-cash effect and currency configuration serialize",
  );
  assert.ok(["40001", "55000"].includes(configuration.find((r) => !r.ok).code));
  await cleanup();
  state = await snapshot();
  assert.ok(
    (
      await operation(
        admin,
        randomUUID(),
        {
          operation: "configure",
          mode: "separate",
          expectedLedgerVersion: state.ledgerVersion,
        },
        "mutate_payment",
      )
    ).ok,
  );
  stage = "post-lock session expiry";
  await expense(1, 0, "10");
  await expense(2, 1, "10");
  state = await snapshot();
  const guardian = await connect(),
    worker = await connect();
  try {
    await guardian.query("begin");
    await guardian.query(
      "select id from app_private.trip where id=$1 for update",
      [trip],
    );
    await owner.query(
      "update app_private.sessions set expires_at=clock_timestamp()+interval '2 seconds' where token_hash=$1",
      [hashes[0]],
    );
    await worker.query("begin");
    await worker.query("set local role cusco_bff");
    const pid = (await worker.query("select pg_backend_pid() pid")).rows[0].pid;
    const waiting = worker
      .query(
        "select app_api.mutate_group_payment($1::text,$2::uuid,$3::jsonb) result",
        [
          hashes[0],
          randomUUID(),
          JSON.stringify({
            ...command,
            amountMinor: "10",
            expectedLedgerVersion: state.ledgerVersion,
          }),
        ],
      )
      .then(() => ({ ok: true }))
      .catch((e) => ({ ok: false, code: e.code }));
    let blocked = false;
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      const r = await owner.query(
        "select wait_event_type='Lock' blocked from pg_stat_activity where pid=$1",
        [pid],
      );
      if (r.rows[0]?.blocked) {
        blocked = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(
      blocked,
      "session was initially checked before waiting on the trip lock",
    );
    let elapsed = false;
    const expiryDeadline = Date.now() + 5000;
    while (Date.now() < expiryDeadline) {
      const result = await owner.query(
        "select expires_at<=clock_timestamp() expired from app_private.sessions where token_hash=$1",
        [hashes[0]],
      );
      if (result.rows[0]?.expired) {
        elapsed = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(
      elapsed,
      "the session expired while the worker waited on the trip",
    );
    await guardian.query("commit");
    const expired = await waiting;
    assert.equal(expired.ok, false);
    assert.equal(
      expired.code,
      "28000",
      "expired actor cannot mutate after financial lock wait",
    );
    await worker.query("rollback");
  } finally {
    await guardian.end();
    await worker.end();
  }
  assert.ok(
    ownEvents(await snapshot()).every((e) => e.state === "rejected"),
    "no active group fixture effects remain",
  );
  console.log(
    "OK: group concurrent replay, opposing recordings, denial-versus-payment, configuration lock and post-lock session expiry.",
  );
} catch {
  console.error(`Group concurrency failed at ${stage} (details withheld).`);
  process.exitCode = 1;
} finally {
  await owner.end();
}
