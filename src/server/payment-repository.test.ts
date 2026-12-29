import { expect, it } from "vitest";
import { parsePaymentContext, paymentLedger } from "./payment-repository.ts";
import { summarizePaymentLedger } from "../domain/payment-summary.ts";

const id = (n: number) =>
  `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ana, bruno, carla] = [1, 2, 3].map(id);
const owed = (receiverId: string, amountMinor: string) => ({
  expenseId: id(9),
  senderId: carla,
  receiverId,
  currency: "PEN",
  amountMinor,
  confirmedMinor: "0",
  pendingMinor: "0",
  remainingMinor: amountMinor,
  description: "Cena",
  spentOn: "2026-12-10",
});
const context = (positions: unknown[]) => ({
  actor: { id: id(20), role: "participant", participantId: ana },
  ledgerVersion: 3,
  configuration: { mode: "separate" },
  configurationChosenBy: null,
  participants: [ana, bruno, carla],
  expenses: [
    {
      id: id(9),
      payerId: ana,
      payers: [
        { participantId: ana, amountMinor: "14000" },
        { participantId: bruno, amountMinor: "10000" },
      ],
      description: "Cena",
      spentOn: "2026-12-10",
      amountMinor: "24000",
      currency: "PEN",
      source: "manual",
      state: "active",
      version: 1,
      splits: [
        { participantId: ana, amountMinor: "8000" },
        { participantId: bruno, amountMinor: "7500" },
        { participantId: carla, amountMinor: "8500" },
      ],
    },
  ],
  payments: [],
  positions,
});

it("acepta que una persona le deba a dos pagadores del mismo gasto", () => {
  const parsed = parsePaymentContext(
    context([owed(ana, "6000"), owed(bruno, "2500")]),
  );
  expect(parsed.positions).toHaveLength(2);
  const { books } = summarizePaymentLedger(paymentLedger(parsed));
  expect(
    Object.fromEntries(
      books.PEN.balances.map((one) => [
        one.participantId,
        String(one.amountMinor),
      ]),
    ),
  ).toEqual({ [ana]: "6000", [bruno]: "2500", [carla]: "-8500" });
});
it("rechaza la misma deuda repetida", () => {
  expect(() =>
    parsePaymentContext(context([owed(ana, "6000"), owed(ana, "6000")])),
  ).toThrow();
});
