import assert from "node:assert/strict";
import {
  PaymentRepository,
  parsePaymentContext,
  validatePaymentCommand,
  paymentLedger,
} from "../src/server/payment-repository.ts";
import { bilateralCards } from "../src/domain/bilateral-settlement.ts";
import { groupSettlementBooks } from "../src/domain/group-settlement.ts";
import { createApi } from "../src/server/api.ts";
import {
  newToken,
  hashToken,
  SESSION_COOKIE,
  csrfToken,
} from "../src/server/tokens.ts";
import {
  rememberPending,
  recoverPending,
} from "../src/domain/pending-operation.ts";
const a = "c7100000-0000-4000-8000-000000000001",
  b = "c7100000-0000-4000-8000-000000000002",
  link = "c7200000-0000-4000-8000-000000000001",
  expenseId = "c7300000-0000-4000-8000-000000000001",
  eventId = "c7400000-0000-4000-8000-000000000001",
  paymentId = "c7500000-0000-4000-8000-000000000001";
const application = {
  eventId,
  expenseId,
  senderId: a,
  receiverId: b,
  currency: "PEN",
  amountMinor: "100",
};
const expense = {
  id: expenseId,
  payerId: b,
  description: "Synthetic group expense",
  spentOn: "2026-01-01",
  amountMinor: "100",
  currency: "PEN",
  source: "manual",
  state: "active",
  version: 1,
  splits: [{ participantId: a, amountMinor: "100" }],
};
const event = {
  id: eventId,
  paymentId,
  kind: "payment",
  senderId: a,
  receiverId: b,
  currency: "PEN",
  amountMinor: "100",
  state: "confirmed",
  version: 1,
  paidOn: "2026-02-03",
  createdAt: "2026-02-04T01:02:03Z",
  actorParticipantId: a,
  involvedParticipants: [a, b],
  allocations: [application],
  sources: [
    {
      expenseId,
      version: 1,
      description: expense.description,
      spentOn: expense.spentOn,
    },
  ],
};
const payment = {
  id: paymentId,
  senderId: a,
  receiverId: b,
  currency: "PEN",
  amountMinor: "100",
  state: "confirmed",
  version: 2,
  createdBy: link,
  confirmedBy: link,
  rejectedBy: null,
  voidedBy: null,
  voidReason: null,
  groupEventId: eventId,
  bilateralEventId: null,
  expenseAllocations: [],
  paidOn: event.paidOn,
  createdAt: event.createdAt,
};
const position = {
  expenseId,
  senderId: a,
  receiverId: b,
  currency: "PEN",
  amountMinor: "100",
  confirmedMinor: "100",
  pendingMinor: "0",
  remainingMinor: "0",
  description: expense.description,
  spentOn: expense.spentOn,
};
const context = {
  actor: { id: link, role: "participant", participantId: a },
  ledgerVersion: 5,
  configuration: { mode: "separate" },
  configurationChosenBy: link,
  participants: [a, b],
  expenses: [expense],
  payments: [payment],
  positions: [position],
  reconciliationRequired: [],
  bilateralEvents: [],
  groupEvents: [event],
  groupCredits: [],
  groupApplications: [application],
  groupCycles: [],
};
const parsed = parsePaymentContext(context);
assert.equal(paymentLedger(parsed).hasConfirmedOffsets, true);
let card = bilateralCards(parsed, a)[0];
assert.equal(card.totals.PEN, 0n);
assert.equal(card.history.length, 0);
assert.equal(card.rows[0].groupEventId, eventId);
assert.equal(card.rows[0].state, "paid");
assert.equal(card.reconciliationRequired.PEN, false);
const edited = {
  ...context,
  expenses: [
    {
      ...expense,
      version: 2,
      amountMinor: "150",
      splits: [{ participantId: a, amountMinor: "150" }],
    },
  ],
  positions: [
    {
      ...position,
      amountMinor: "150",
      confirmedMinor: "0",
      remainingMinor: "150",
    },
  ],
  groupApplications: [],
  groupCredits: [
    {
      eventId,
      senderId: b,
      receiverId: a,
      currency: "PEN",
      amountMinor: "100",
    },
  ],
};
card = bilateralCards(parsePaymentContext(edited), a)[0];
assert.equal(card.totals.PEN, -50n);
assert.equal(
  card.rows.find((r) => r.kind === "group-credit").amountMinor,
  100n,
);
assert.equal(card.reconciliationRequired.PEN, false);
const rejected = {
  ...context,
  payments: [
    {
      ...payment,
      state: "rejected",
      confirmedBy: null,
      rejectedBy: link,
      version: 3,
    },
  ],
  groupEvents: [{ ...event, state: "rejected", version: 2 }],
  groupApplications: [],
  positions: [{ ...position, confirmedMinor: "0", remainingMinor: "100" }],
};
card = bilateralCards(parsePaymentContext(rejected), a)[0];
assert.equal(card.rows[0].rejected, true);
assert.equal(card.rows[0].state, "pending");
assert.equal(card.rows[0].groupEventId, eventId);
const creditOnly = { ...edited, expenses: [], positions: [] };
assert.equal(
  bilateralCards(parsePaymentContext(creditOnly), a)[0].totals.PEN,
  100n,
);
// A corrected expense after a joint settlement is an ordinary, unblocked balance.
const receiptId = crypto.randomUUID();
const corrected = {
  ...context,
  payments: [],
  groupEvents: [],
  groupApplications: [],
  groupCycles: [],
  expenses: [
    {
      ...expense,
      amountMinor: "90",
      splits: [{ participantId: a, amountMinor: "90" }],
    },
  ],
  positions: [
    {
      ...position,
      amountMinor: "90",
      confirmedMinor: "90",
      remainingMinor: "0",
    },
  ],
  crossSpaceMovements: [
    {
      receiptId,
      senderId: a,
      receiverId: b,
      currency: "PEN",
      amountMinor: "100",
      appliedOn: "2026-02-03",
    },
  ],
  groupCredits: [],
  reconciliationRequired: [
    {
      creditId: receiptId,
      senderId: a,
      receiverId: b,
      currency: "PEN",
      amountMinor: "10",
    },
  ],
};
card = bilateralCards(parsePaymentContext(corrected), a)[0];
assert.equal(card.totals.PEN, 10n);
assert.equal(card.reconciliationRequired.PEN, false);
assert.equal(
  card.rows.find((r) => r.kind === "group-credit").groupEventId,
  null,
);
const correctedBook = groupSettlementBooks(parsePaymentContext(corrected)).PEN;
assert.deepEqual(correctedBook.blockReasons, []);
assert.deepEqual(correctedBook.transfers, [
  { senderId: b, receiverId: a, currency: "PEN", amountMinor: 10n },
]);
// The browser reads the already normalized ledger again without changing it.
const normalized = parsePaymentContext(corrected);
assert.deepEqual(parsePaymentContext(normalized), normalized);
// The same excess can come from a payment registered inside this space.
const localCorrection = {
  ...corrected,
  crossSpaceMovements: [],
  payments: [
    {
      ...payment,
      groupEventId: null,
      expenseAllocations: [{ expenseId: expense.id, amountMinor: "100" }],
    },
  ],
  reconciliationRequired: [
    { ...corrected.reconciliationRequired[0], creditId: payment.id },
  ],
};
card = bilateralCards(parsePaymentContext(localCorrection), a)[0];
assert.equal(card.totals.PEN, 10n);
assert.equal(card.reconciliationRequired.PEN, false);
assert.deepEqual(
  groupSettlementBooks(parsePaymentContext(localCorrection)).PEN.blockReasons,
  [],
);
const excess = corrected.reconciliationRequired[0];
for (const altered of [
  {
    ...corrected,
    reconciliationRequired: [{ ...excess, amountMinor: "101" }],
  },
  {
    ...corrected,
    reconciliationRequired: [{ ...excess, senderId: b, receiverId: a }],
  },
  { ...corrected, reconciliationRequired: [{ ...excess, creditId: "x" }] },
  { ...corrected, crossSpaceMovements: [] },
  { ...context, groupEvents: [] },
  { ...context, payments: [{ ...payment, amountMinor: "99" }] },
  {
    ...context,
    groupEvents: [{ ...event, sources: [{ ...event.sources[0], version: 2 }] }],
  },
  {
    ...edited,
    groupCredits: [{ ...edited.groupCredits[0], senderId: a, receiverId: b }],
  },
  {
    ...context,
    groupApplications: [{ ...application, eventId: crypto.randomUUID() }],
  },
  { ...context, groupCycles: [{ currency: "PEN", participantIds: [a, a] }] },
  {
    ...context,
    groupEvents: [{ ...event, allocations: [application, application] }],
  },
])
  assert.throws(() => parsePaymentContext(altered));
const commands = [
  {
    operation: "group-settle",
    senderId: a,
    receiverId: b,
    currency: "PEN",
    amountMinor: "100",
    expectedLedgerVersion: 5,
    paidOn: "2026-02-03",
  },
  { operation: "group-consolidate", currency: "PEN", expectedLedgerVersion: 5 },
  {
    operation: "group-deny",
    id: eventId,
    expectedPaymentVersion: 1,
    expectedLedgerVersion: 5,
  },
];
for (const command of commands) validatePaymentCommand(command);
for (const patch of [
  { amountMinor: "0" },
  { amountMinor: "01" },
  { amountMinor: 100 },
  { receiverId: a },
  { currency: "EUR" },
  { paidOn: "2026-02-30" },
  { actor: { role: "admin" } },
  { sources: [] },
])
  assert.throws(() => validatePaymentCommand({ ...commands[0], ...patch }));
assert.throws(() => validatePaymentCommand({ ...commands[1], senderId: a }));
for (const expectedAmountMinor of ["0", "100"])
  validatePaymentCommand({
    operation: "settle",
    participantId: a,
    counterpartyId: b,
    kind: "net",
    currency: "PEN",
    expectedLedgerVersion: 5,
    expectedAmountMinor,
  });
for (const expectedAmountMinor of ["-1", "01", 100, "1.00"])
  assert.throws(() =>
    validatePaymentCommand({
      operation: "settle",
      participantId: a,
      counterpartyId: b,
      kind: "net",
      currency: "PEN",
      expectedLedgerVersion: 5,
      expectedAmountMinor,
    }),
  );
assert.throws(() =>
  validatePaymentCommand({
    operation: "settle",
    participantId: a,
    counterpartyId: b,
    kind: "expense",
    expenseId,
    currency: "PEN",
    expectedLedgerVersion: 5,
    expectedAmountMinor: "100",
  }),
);
const part = {
  operation: "settle",
  participantId: a,
  counterpartyId: b,
  kind: "net",
  currency: "PEN",
  expectedLedgerVersion: 5,
  expectedAmountMinor: "100",
  amountMinor: "40",
};
validatePaymentCommand(part);
validatePaymentCommand({ ...part, amountMinor: "100" });
for (const patch of [
  { amountMinor: "0" },
  { amountMinor: "101" },
  { amountMinor: 40 },
  { amountMinor: "4.0" },
  { expectedAmountMinor: undefined },
  { kind: "expense", expenseId, expectedAmountMinor: undefined },
])
  assert.throws(() => validatePaymentCommand({ ...part, ...patch }));
const token = newToken();
let calls = 0;
const repo = new PaymentRepository({
  query: async (sql, values) => {
    calls++;
    assert.match(sql, /app_api\.mutate_group_payment/);
    assert.equal(values[0], hashToken(token));
    assert.equal(values[1], eventId);
    assert.ok(!sql.includes(token));
    assert.deepEqual(JSON.parse(values[2]), commands[calls - 1]);
    return { rows: [{ result: context }] };
  },
});
for (const command of commands)
  assert.deepEqual(await repo.mutate(token, eventId, command), parsed);
for (const message of ["group_version_conflict", "group_positions_conflict"])
  await assert.rejects(
    new PaymentRepository({
      query: async () => {
        throw { code: "40001", message };
      },
    }).mutate(token, eventId, commands[0]),
    (e) => e.code === "STALE_VERSION",
  );
await assert.rejects(
  new PaymentRepository({
    query: async () => {
      throw { code: "55000", message: "group_event_required" };
    },
  }).mutate(token, eventId, commands[0]),
  (e) => e.code === "CONFLICT",
);
const store = new Map();
const storage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, v),
  removeItem: (k) => store.delete(k),
};
for (const command of commands) {
  const pending = { key: crypto.randomUUID(), command };
  await rememberPending(pending, "A".repeat(43), storage, "payments");
  assert.deepEqual(
    await recoverPending("A".repeat(43), storage, "payments"),
    pending,
  );
  assert.ok(![...store.values()].some((v) => v.includes(command.operation)));
}
let writes = 0;
let readContext = parsed;
const api = createApi({
  appUrl: "https://cusco.example",
  rateSecret: "s".repeat(64),
  vercel: false,
  access: {
    quota: async () => true,
    context: async () => {},
    exchange: async () => {},
    logout: async () => {},
    revoke: async () => {},
  },
  expenses: { list: async () => [], mutate: async () => {} },
  payments: {
    context: async () => readContext,
    mutate: async (_token, _key, command) => {
      writes++;
      assert.ok(commands.some((c) => c.operation === command.operation));
      return parsed;
    },
  },
});
function request(command, headers = {}) {
  return new Request("https://cusco.example/api/payments", {
    method: "POST",
    headers: {
      Origin: "https://cusco.example",
      Cookie: `${SESSION_COOKIE}=${token}`,
      "Content-Type": "application/json",
      "X-CSRF-Token": csrfToken(token),
      "Idempotency-Key": eventId,
      ...headers,
    },
    body: JSON.stringify(command),
  });
}
for (const command of commands)
  assert.equal((await api(request(command), "paymentMutate")).status, 200);
assert.equal(writes, 3);
for (const headers of [
  { "X-CSRF-Token": "" },
  { Origin: "https://other.example" },
  { Cookie: "" },
])
  assert.notEqual(
    (await api(request(commands[0], headers), "paymentMutate")).status,
    200,
  );
assert.equal(writes, 3);
const readRequest = () =>
  new Request("https://cusco.example/api/payments", {
    headers: { Cookie: `${SESSION_COOKIE}=${token}` },
  });
readContext = {
  ...parsed,
  expenses: [
    expense,
    {
      ...expense,
      id: "c7300000-0000-4000-8000-000000000002",
      payerId: a,
      splits: [{ participantId: b, amountMinor: "100" }],
    },
  ],
  payments: [],
  groupEvents: [],
  groupApplications: [],
  groupCredits: [],
  positions: [
    { ...position, confirmedMinor: "0", remainingMinor: "100" },
    {
      ...position,
      expenseId: "c7300000-0000-4000-8000-000000000002",
      senderId: b,
      receiverId: a,
      confirmedMinor: "0",
      remainingMinor: "100",
    },
  ],
};
let response = await api(readRequest(), "payments");
assert.equal(response.status, 200);
let { summary } = await response.json();
assert.equal(summary.netBalanced, true);
assert.equal(
  summary.closed,
  false,
  "net-zero cycles still need explicit consolidation",
);
readContext = parsed;
response = await api(readRequest(), "payments");
({ summary } = await response.json());
assert.equal(summary.netBalanced, true);
assert.equal(
  summary.closed,
  true,
  "closed claims and balanced cash are complete",
);
console.log(
  "OK: group commands, validated cash/source links, explicit credits, denial, encrypted recovery and protected API dispatch.",
);
