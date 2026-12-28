import { expect, test } from "vitest";
import { groupBalances } from "./group-balances.ts";
import type { PaymentContext } from "./payment-repository.ts";

const [ana, beto, caro, hugo] = ["a", "b", "c", "d"];
const debt = (senderId: string, receiverId: string, amount: number) => ({
  expenseId: `${senderId}${receiverId}`,
  senderId,
  receiverId,
  currency: "PEN" as const,
  amountMinor: String(amount),
  confirmedMinor: "0",
  pendingMinor: "0",
  remainingMinor: String(amount),
  description: "Gasto",
  spentOn: "2026-12-01",
});
function context(debts: [string, string, number][], me: string | null) {
  return {
    actor: { role: "participant", participantId: me },
    participants: [ana, beto, caro, hugo],
    configuration: { mode: "separate" },
    configurationChosenBy: "x",
    expenses: debts.map(([sender, receiver, amount]) => ({
      id: sender + receiver,
      payerId: receiver,
      currency: "PEN",
      amountMinor: String(amount),
      splits: [{ participantId: sender, amountMinor: String(amount) }],
    })),
    payments: [],
    positions: debts.map((args) => debt(...args)),
  } as unknown as PaymentContext;
}
const space = { id: "s", name: "Viaje" };
const names = new Map([
  [ana, "Ana"],
  [beto, "Beto"],
  [caro, "Caro"],
]);

test("lo que se compensa entre todos no aparece como saldo", () => {
  // Beto owes Ana what Ana owes Caro and Hugo.
  const debts: [string, string, number][] = [
    [beto, ana, 18385],
    [ana, caro, 17071],
    [ana, hugo, 1314],
  ];
  expect(groupBalances(space, context(debts, ana), names)).toEqual([]);
  expect(
    groupBalances(space, context(debts, beto), names).map((row) => row.PEN),
  ).toEqual(["-17071", "-1314"]);
});
test("queda solo el resultado del consolidado, con su espacio", () => {
  const debts: [string, string, number][] = [
    [beto, ana, 5000],
    [ana, caro, 3000],
  ];
  const rows = groupBalances(space, context(debts, ana), names);
  expect(rows).toEqual([
    {
      id: beto,
      name: "Beto",
      PEN: "2000",
      USD: "0",
      spaceCount: 1,
      spaceName: "Viaje",
      apart: "s",
      consolidated: true,
    },
  ]);
  expect(groupBalances(space, context(debts, null), names)).toEqual([]);
});
