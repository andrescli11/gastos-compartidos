import { expect, test } from "vitest";
import type { PaymentContext } from "../server/payment-repository.ts";
import { bilateralCards } from "./bilateral-settlement.ts";
import {
  deniable,
  latestFirst,
  merge,
  paymentTitle,
  spacePayments,
  statement,
  subtotal,
} from "./movements.ts";

const [ana, beto, caro] = ["a", "b", "c"];
const names: Record<string, string> = { a: "Ana", b: "Beto", c: "Caro" };
const name = (id: string) => names[id];
/** An expense that `debtor` owes to `payer`, already paid up to `paid`. */
type Part = [
  id: string,
  debtor: string,
  payer: string,
  minor: number,
  paid: number,
  day: string,
  hour?: string,
];
const at = (day: string, hour = "10") => `${day}T${hour}:00:00Z`;
function context(parts: Part[], more: object = {}) {
  return {
    actor: { role: "participant", participantId: ana },
    participants: [ana, beto, caro],
    configuration: { mode: "separate" },
    expenses: parts.map(([id, debtor, payer, minor, , day, hour]) => ({
      id,
      payerId: payer,
      description: id,
      spentOn: day,
      currency: "PEN",
      amountMinor: String(minor),
      createdAt: at(day, hour),
      splits: [{ participantId: debtor, amountMinor: String(minor) }],
    })),
    payments: [],
    positions: parts.map(([id, senderId, receiverId, minor, paid, day]) => ({
      expenseId: id,
      senderId,
      receiverId,
      currency: "PEN",
      amountMinor: String(minor),
      confirmedMinor: String(paid),
      pendingMinor: "0",
      remainingMinor: String(minor - paid),
      description: id,
      spentOn: day,
    })),
    ...more,
  } as unknown as PaymentContext;
}
const event = (more: object) => ({
  id: "e1",
  paymentId: "p1",
  participantId: ana,
  counterpartyId: beto,
  currency: "PEN",
  state: "confirmed",
  version: 1,
  senderId: beto,
  receiverId: ana,
  amountMinor: "7000",
  offsetMinor: "3000",
  paidOn: "2026-12-10",
  createdAt: at("2026-12-10", "12"),
  allocations: [],
  ...more,
});
const account = (ledger: PaymentContext, me = ana, other = beto) => {
  const card = bilateralCards(ledger, me).find(
    (one) => one.counterpartyId === other,
  )!;
  return { card, rows: statement(ledger, me, card) };
};
const lines = (rows: ReturnType<typeof account>["rows"]) =>
  rows.map((row) => [
    row.kind === "payment"
      ? paymentTitle(row, [ana], name)
      : row.kind === "expense"
        ? row.description
        : row.description,
    row.effectMinor,
  ]);

test("la cuenta de cada persona suma exactamente su saldo", () => {
  const ledger = context(
    [
      ["Hotel", beto, ana, 10000, 10000, "2026-12-01"],
      ["Taxi", ana, beto, 3000, 3000, "2026-12-02"],
      ["Cena", beto, ana, 5000, 0, "2026-12-11"],
    ],
    { bilateralEvents: [event({})] },
  );
  const { card, rows } = account(ledger);
  expect(lines(rows)).toEqual([
    ["Cena", "5000"],
    ["Beto te pagó", "-7000"],
    ["Taxi", "-3000"],
    ["Hotel", "10000"],
  ]);
  expect(card.totals.PEN).toBe(5000n);
  expect(subtotal(rows)).toEqual([{ currency: "PEN", amountMinor: 5000n }]);
  // The other side reads the same account the other way round.
  expect(
    subtotal(account(ledger, beto, ana).rows).map((one) => one.amountMinor),
  ).toEqual([-5000n]);
});

test("un pago no recibido se ve pero no cuenta", () => {
  const { rows } = account(
    context([["Hotel", beto, ana, 7000, 0, "2026-12-01"]], {
      bilateralEvents: [event({ state: "rejected" })],
    }),
  );
  expect(lines(rows)).toEqual([
    ["Beto te pagó", "0"],
    ["Hotel", "7000"],
  ]);
});

test("un pago desde el inicio es el neto de lo que aplicó en el espacio", () => {
  const leg = {
    receiptId: "r1",
    currency: "PEN",
    appliedOn: "2026-12-05",
    createdAt: at("2026-12-06"),
  };
  const ledger = context(
    [
      ["Hotel", beto, ana, 10000, 10000, "2026-12-01"],
      ["Taxi", ana, beto, 3000, 3000, "2026-12-02"],
    ],
    {
      crossSpaceMovements: [
        { ...leg, senderId: ana, receiverId: beto, amountMinor: "3000" },
        { ...leg, senderId: beto, receiverId: ana, amountMinor: "10000" },
      ],
    },
  );
  expect(lines(account(ledger).rows)[0]).toEqual(["Beto te pagó", "-7000"]);
  expect(subtotal(account(ledger).rows)[0].amountMinor).toBe(0n);
  expect(deniable(spacePayments(ledger)[0], () => true)).toBe(false);
});

test("lo compensado con más personas queda en una línea aparte", () => {
  const ledger = context([["Hotel", beto, ana, 10000, 10000, "2026-12-01"]], {
    groupEvents: [
      {
        id: "g1",
        paymentId: null,
        kind: "consolidation",
        senderId: null,
        receiverId: null,
        currency: "PEN",
        amountMinor: "0",
        state: "confirmed",
        paidOn: "2026-12-03",
        createdAt: at("2026-12-03"),
        involvedParticipants: [ana, beto, caro],
        allocations: [],
        sources: [],
      },
    ],
  });
  expect(lines(account(ledger).rows)).toEqual([
    ["Saldos consolidados", "0"],
    ["Hotel", "10000"],
    ["Descontado con otras personas del espacio", "-10000"],
  ]);
});

test("gastos y pagos van por fecha y luego por ingreso a la app", () => {
  const pay = (key: string, day: string, hour: string) =>
    ({
      key,
      kind: "payment",
      date: day,
      createdAt: at("2026-12-20", hour),
    }) as unknown as ReturnType<typeof spacePayments>[number];
  const spent = (key: string, date: string, createdAt: string | null) => ({
    key,
    date,
    createdAt,
  });
  const list = merge(
    [
      spent("recién guardado", "2026-12-20", null),
      spent("tarde", "2026-12-20", at("2026-12-20", "15")),
      spent("mañana", "2026-12-20", at("2026-12-20", "09")),
      spent("antes", "2026-12-01", at("2026-12-25")),
    ],
    [pay("pago 8", "2026-12-20", "08"), pay("pago 12", "2026-12-20", "12")],
  );
  expect(list.map((one) => one.key)).toEqual([
    "recién guardado",
    "tarde",
    "pago 12",
    "mañana",
    "pago 8",
    "antes",
  ]);
  expect(
    latestFirst(
      { date: null, createdAt: null },
      { date: "2026-01-01", createdAt: null },
    ),
  ).toBeGreaterThan(0);
});

test("solo quien recibió puede decir que no recibió", () => {
  const [payment] = spacePayments(
    context([], { bilateralEvents: [event({})] }),
  );
  expect(deniable(payment, (id) => id === ana)).toBe(true);
  expect(deniable(payment, (id) => id === beto)).toBe(false);
  expect(paymentTitle(payment, [beto], name)).toBe("Pagaste a Ana");
  expect(paymentTitle(payment, [caro], name)).toBe("Beto pagó a Ana");
});
