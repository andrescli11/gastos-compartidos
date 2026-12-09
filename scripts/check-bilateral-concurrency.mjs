import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
if (
  process.env.CI !== "true" ||
  process.env.GITHUB_ACTIONS !== "true" ||
  process.env.CUSCO_DB_TEST_DISPOSABLE !== "yes" ||
  process.env.PGDATABASE !== "cusco_test" ||
  !["127.0.0.1", "localhost", "::1", "[::1]"].includes(process.env.PGHOST ?? "")
)
  throw new Error("Only isolated disposable loopback CI database is accepted.");
function run(statement, onOutput) {
  return new Promise((resolve) => {
    const child = spawn(
      "psql",
      [
        "-X",
        "--no-password",
        "-qAt",
        "-v",
        "ON_ERROR_STOP=1",
        "-v",
        "VERBOSITY=sqlstate",
        "-c",
        statement,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "",
      sqlState = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), 15000);
    child.stdout.on("data", (chunk) => {
      output += chunk;
      onOutput?.(output);
    });
    child.stderr.on("data", (chunk) => {
      const match = String(chunk).match(/ERROR:\s+([A-Z0-9]{5})/);
      if (match) sqlState = match[1];
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ ok: false, output: "", sqlState });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, output: output.trim(), sqlState });
    });
  });
}
const trip = "00000000-0000-4000-8000-000000000001",
  a = randomUUID(),
  b = randomUUID(),
  actorA = randomUUID(),
  actorB = randomUUID(),
  admin = randomUUID();
const hashA = randomBytes(32).toString("hex"),
  hashB = randomBytes(32).toString("hex"),
  hashAdmin = randomBytes(32).toString("hex");
const literal = (value) =>
  "'" + JSON.stringify(value).replaceAll("'", "''") + "'::jsonb";
const invoke = (hash, key, command) =>
  `begin;set local role cusco_bff;select app_api.mutate_bilateral_payment('${hash}','${key}',${literal(command)});commit;`;
const snapshot = async () => {
  const r = await run(
    `begin;set local role cusco_bff;select app_api.payment_context('${hashAdmin}');commit;`,
  );
  assert.ok(r.ok, "read bilateral snapshot");
  return JSON.parse(r.output);
};
assert.ok(
  (
    await run(`begin;
insert into app_private.participants(id,trip_id,display_name) values('${a}','${trip}','Bilateral concurrency A'),('${b}','${trip}','Bilateral concurrency B');
insert into app_private.access_links(id,trip_id,participant_id,role,token_hash) values('${actorA}','${trip}','${a}','participant','${randomBytes(32).toString("hex")}'),('${actorB}','${trip}','${b}','participant','${randomBytes(32).toString("hex")}'),('${admin}','${trip}',null,'admin','${randomBytes(32).toString("hex")}');
insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values('${trip}','${actorA}','${hashA}',1,now()+interval '1 hour'),('${trip}','${actorB}','${hashB}',1,now()+interval '1 hour'),('${trip}','${admin}','${hashAdmin}',1,now()+interval '1 hour');commit;`)
  ).ok,
  "setup isolated bilateral actors",
);
const expense = (payer, participant, amount) => ({
  operation: "create",
  payerId: payer,
  description: "Disposable bilateral concurrency expense",
  spentOn: "2026-01-01",
  amountMinor: amount,
  currency: "PEN",
  splits: [{ participantId: participant, amountMinor: amount }],
});
for (const command of [expense(b, a, "100"), expense(a, b, "60")])
  assert.ok(
    (
      await run(
        `begin;set local role cusco_bff;select app_api.mutate_expense('${hashAdmin}','${randomUUID()}',${literal(command)});commit;`,
      )
    ).ok,
    "create bilateral debt",
  );
let state = await snapshot();
const command = {
  operation: "settle",
  participantId: a,
  counterpartyId: b,
  currency: "PEN",
  kind: "net",
  expectedLedgerVersion: state.ledgerVersion,
};
const opposing = { ...command, participantId: b, counterpartyId: a };
const keys = [randomUUID(), randomUUID()];
const settles = await Promise.all([
  run(invoke(hashA, keys[0], command)),
  run(invoke(hashB, keys[1], opposing)),
]);
assert.equal(
  settles.filter((r) => r.ok).length,
  1,
  "opposing settlement commands consume the pair once",
);
const winner = settles.findIndex((r) => r.ok);
const replays = await Promise.all([
  run(
    invoke(
      winner === 0 ? hashA : hashB,
      keys[winner],
      winner === 0 ? command : opposing,
    ),
  ),
  run(
    invoke(
      winner === 0 ? hashA : hashB,
      keys[winner],
      winner === 0 ? command : opposing,
    ),
  ),
]);
assert.ok(
  replays.every((r) => r.ok && r.output === settles[winner].output),
  "duplicate concurrent clicks return durable original snapshot",
);
state = await snapshot();
const ownEvents = () =>
  state.bilateralEvents.filter(
    (e) =>
      (e.participantId === a && e.counterpartyId === b) ||
      (e.participantId === b && e.counterpartyId === a),
  );
assert.equal(ownEvents().length, 1);
const event = ownEvents()[0];
assert.equal(event.amountMinor, "40");
assert.equal(event.offsetMinor, "60");
assert.equal(event.state, "confirmed");
assert.equal(
  state.payments.filter((p) => p.bilateralEventId === event.id).length,
  1,
);
assert.equal(
  state.positions
    .filter(
      (p) =>
        p.currency === "PEN" &&
        ((p.senderId === a && p.receiverId === b) ||
          (p.senderId === b && p.receiverId === a)),
    )
    .reduce((sum, p) => sum + BigInt(p.remainingMinor), 0n),
  0n,
);
const deny = {
  operation: "deny",
  id: event.id,
  expectedPaymentVersion: 1,
  expectedLedgerVersion: state.ledgerVersion,
};
const denials = await Promise.all([
  run(invoke(hashB, randomUUID(), deny)),
  run(invoke(hashAdmin, randomUUID(), deny)),
]);
assert.equal(
  denials.filter((r) => r.ok).length,
  1,
  "receiver/admin concurrent reversal commits exactly once",
);
state = await snapshot();
assert.equal(ownEvents()[0].state, "rejected");
assert.equal(ownEvents()[0].version, 2);
assert.equal(
  state.payments.find((p) => p.bilateralEventId === event.id).state,
  "rejected",
);
assert.equal(
  state.positions
    .filter(
      (p) =>
        p.currency === "PEN" &&
        ((p.senderId === a && p.receiverId === b) ||
          (p.senderId === b && p.receiverId === a)),
    )
    .reduce((sum, p) => sum + BigInt(p.remainingMinor), 0n),
  160n,
  "all gross obligations restored, not only net cash",
);
assert.equal(
  (
    await run(
      `select count(*) from app_private.bilateral_audit_events where event_id='${event.id}' and action='bilateral.settle'`,
    )
  ).output,
  "1",
);
assert.equal(
  (
    await run(
      `select count(*) from app_private.bilateral_audit_events where event_id='${event.id}' and action='bilateral.deny'`,
    )
  ).output,
  "1",
);

// A session checked before waiting for the financial lock must be checked again
// after that lock is acquired. No receipt may be created after its expiration.
const staleCommand = { ...command, expectedLedgerVersion: state.ledgerVersion };
let acquired;
const held = new Promise((resolve) => {
  acquired = resolve;
});
const holding = run(
  `begin;select 1 from app_private.trip where id='${trip}' for update;select 'BILATERAL_LOCK_HELD';select pg_sleep(3);commit;`,
  (output) => {
    if (output.includes("BILATERAL_LOCK_HELD")) acquired();
  },
);
await Promise.race([
  held,
  new Promise((_, reject) =>
    setTimeout(
      () => reject(Error("Financial lock fixture did not signal readiness.")),
      10000,
    ),
  ),
]);
assert.ok(
  (
    await run(
      `update app_private.sessions set expires_at=clock_timestamp()+interval '1 second' where token_hash='${hashA}'`,
    )
  ).ok,
);
const expired = await run(invoke(hashA, randomUUID(), staleCommand));
assert.equal(
  expired.ok,
  false,
  "expired session cannot settle after lock wait",
);
assert.equal(
  expired.sqlState,
  "28000",
  "expiry produces authorization failure instead of a financial mutation",
);
assert.ok((await holding).ok);
state = await snapshot();
assert.equal(ownEvents().length, 1, "expiry did not create another event");
assert.equal(ownEvents()[0].state, "rejected");
// No active financial fixture effect remains. Historical denied events/cash
// stay present for the subsequent backup/restore roundtrip.
console.log(
  "OK: PostgreSQL bilateral races, durable replay, atomic denial, exact gross restoration and post-lock session expiry.",
);
