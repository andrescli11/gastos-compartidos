import { expect, test } from "vitest";
import { calculateBalances, isIndividual, type Expense } from "./money.ts";
import {
  debtsOf,
  fillPaid,
  mainPayer,
  manager,
  payersProblem,
  whoPaid,
} from "./payers.ts";
import { consolidatedBalances, convertExpense } from "./settlement.ts";

const assert = {
  equal: (a: unknown, b: unknown) => expect(a).toBe(b),
  deepEqual: (a: unknown, b: unknown) => expect(a).toEqual(b),
  match: (a: string, b: RegExp) => expect(a).toMatch(b),
  throws: (run: () => unknown) => expect(run).toThrow(),
};
const parts = (...values: (string | number)[]) =>
  Array.from({ length: values.length / 2 }, (_, i) => ({
    participantId: String(values[i * 2]),
    amountMinor: String(values[i * 2 + 1]),
  }));
const dinner = {
  payerId: "ana",
  amountMinor: "24000",
  payers: parts("ana", 14000, "bruno", 10000),
  splits: parts("ana", 7000, "bruno", 8000, "carla", 7000, "diego", 2000),
};
const minor = (list: { participantId: string; amountMinor: string }[]) =>
  list.map((one) => ({ ...one, amountMinor: BigInt(one.amountMinor) }));

test("cruza lo que puso cada uno con su parte", () => {
  assert.deepEqual(debtsOf(dinner), [
    { from: "carla", to: "ana", amountMinor: 7000n },
    { from: "diego", to: "bruno", amountMinor: 2000n },
  ]);
  // Con un solo pagador, cada uno le debe su parte.
  assert.deepEqual(
    debtsOf({ ...dinner, payers: undefined }).map((one) => [
      one.from,
      one.to,
      one.amountMinor,
    ]),
    [
      ["bruno", "ana", 8000n],
      ["carla", "ana", 7000n],
      ["diego", "ana", 2000n],
    ],
  );
});
test("los saldos suman cero también en dólares", () => {
  const expense: Expense = {
    payerId: "ana",
    currency: "USD",
    amountMinor: 1001n,
    payers: minor(parts("ana", 500, "bruno", 501)),
    splits: minor(parts("ana", 333, "bruno", 334, "carla", 334)),
  };
  const sum = (book: Map<string, bigint>) =>
    [...book.values()].reduce((a, b) => a + b, 0n);
  assert.equal(calculateBalances([expense]).USD.get("bruno"), 167n);
  assert.equal(sum(calculateBalances([expense]).USD), 0n);
  const rate = { numerator: 37333n, denominator: 10000n };
  assert.equal(sum(consolidatedBalances([expense], rate)), 0n);
  const soles = convertExpense(expense, rate)!;
  assert.equal(
    soles.payers!.reduce((a, b) => a + b.amountMinor, 0n),
    soles.amountMinor,
  );
  assert.throws(() =>
    calculateBalances([
      { ...expense, payers: minor(parts("ana", 500, "bruno", 500)) },
    ]),
  );
});
test("el céntimo sobrante es de quien más puso", () => {
  assert.equal(mainPayer(dinner), "ana");
  assert.equal(
    mainPayer({ payerId: "ana", payers: parts("ana", 10, "bruno", 20) }),
    "bruno",
  );
  assert.equal(
    mainPayer({ payerId: "bruno", payers: parts("ana", 10, "bruno", 10) }),
    "bruno",
  );
});
test("completa lo que nadie dijo", () => {
  assert.deepEqual(
    fillPaid("120", [
      { id: "ana", amount: "80" },
      { id: "bruno", amount: null },
    ]),
    parts("ana", 8000, "bruno", 4000),
  );
  assert.deepEqual(
    fillPaid("", [
      { id: "ana", amount: null },
      { id: "bruno", amount: null },
    ]),
    parts("ana", "", "bruno", ""),
  );
});
test("explica qué falta para guardar varios pagadores", () => {
  const all = () => true;
  assert.equal(payersProblem(undefined, "24000", "PEN"), "");
  assert.equal(payersProblem(dinner.payers, "24000", "PEN", all), "");
  assert.match(payersProblem(parts("ana", 24000), "24000", "PEN"), /dos/);
  assert.equal(
    payersProblem(parts("ana", 14000, "bruno", 8000), "24000", "PEN"),
    "Faltan S/ 20.00. Lo que puso cada uno debe sumar S/ 240.00.",
  );
  assert.match(
    payersProblem(parts("ana", 14000, "bruno", 11000), "24000", "PEN"),
    /^Sobran S\/ 10\.00/,
  );
  assert.match(
    payersProblem(dinner.payers, "24000", "PEN", () => false),
    /alguien que sí pagó/,
  );
});
test("dice quién pagó y quién lo administra", () => {
  const name = (id: string) => id[0].toUpperCase() + id.slice(1);
  assert.equal(whoPaid(dinner, name, "ana"), "pagaron tú y Bruno");
  assert.equal(whoPaid(dinner, name, "carla"), "pagaron Ana y Bruno");
  assert.equal(whoPaid({ payerId: "ana" }, name, "ana"), "pagaste tú");
  assert.equal(
    manager(dinner.payers, "carla", "bruno", () => true),
    "bruno",
  );
  assert.equal(
    manager(dinner.payers, "ana", "bruno", () => true),
    "ana",
  );
  assert.equal(isIndividual({ ...dinner, splits: parts("ana", 24000) }), false);
});
