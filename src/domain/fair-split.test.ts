import { describe, expect, it } from "vitest";
import { fairSplit, roundingLimit } from "./fair-split";
import { itemShares, itemSplit } from "./expense-items";
import { equalSplit } from "./money";

const id = (n: number) =>
  `10000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const some = (count: number) =>
  Array.from({ length: count }, (_, index) => id(index + 1));
const amounts = (parts: { amountMinor: bigint }[]) =>
  parts.map((part) => Number(part.amountMinor));

describe("reparto sin céntimos de diferencia", () => {
  it("quienes consumieron lo mismo pagan igual, en montos redondos", () => {
    const all = some(8);
    const most = all.slice(0, 6);
    const items = [
      { name: "Para todos", amountMinor: "99100", participantIds: all },
      { name: "Para seis", amountMinor: "31800", participantIds: most },
    ];
    const { shares, how } = itemSplit(items, id(1));
    expect(amounts(shares)).toEqual([
      17690, 17690, 17690, 17690, 17690, 17690, 12380, 12380,
    ]);
    expect(how).toBe("rounded");
  });
  it("no toca un reparto que ya es exacto", () => {
    const items = [
      { name: "Menú", amountMinor: "1235", participantIds: [id(1)] },
      { name: "Lomo", amountMinor: "1765", participantIds: [id(2)] },
    ];
    expect(amounts(itemShares(items, id(1)))).toEqual([1235, 1765]);
    expect(amounts(equalSplit(1005n, some(3), id(1)))).toEqual([335, 335, 335]);
  });
  it("si no hay montos redondos, iguala al céntimo", () => {
    const all = some(4);
    const items = [
      { name: "Para todos", amountMinor: "1001", participantIds: all },
      { name: "Postre", amountMinor: "701", participantIds: all.slice(0, 2) },
    ];
    const { shares, how } = itemSplit(items);
    const [one, two, three, four] = amounts(shares);
    expect([one, three]).toEqual([two, four]);
    expect(one + two + three + four).toBe(1702);
    expect(how).toBe("rounded");
  });
  it("si no se puede igualar, la diferencia es de quien pagó", () => {
    expect(amounts(equalSplit(10000n, some(3), id(2)))).toEqual([
      3333, 3334, 3333,
    ]);
    // 1.875 each: the others round up and the payer puts in less.
    expect(amounts(equalSplit(15n, some(8), id(8)))).toEqual([
      2, 2, 2, 2, 2, 2, 2, 1,
    ]);
  });
  it("si quien pagó no participa, el céntimo se reparte", () => {
    expect(amounts(equalSplit(10000n, some(3), id(9)))).toEqual([
      3334, 3333, 3333,
    ]);
  });
  it("siempre suma, iguala, respeta el orden y se aleja poco", () => {
    let seed = 7;
    const random = (limit: number) =>
      (seed = (seed * 48271) % 2147483647) % limit;
    for (let round = 0; round < 1500; round++) {
      const people = some(2 + random(9)).map((one) => ({
        id: one,
        weight: BigInt(300 + 100 * random(5)),
      }));
      const total = BigInt(people.length * 300 + random(200000));
      const payer = people[random(people.length)].id;
      const { amounts: parts, how } = fairSplit(total, people, payer);
      const whole = people.reduce((all, one) => all + one.weight, 0n);
      expect(parts.reduce((all, one) => all + one, 0n)).toBe(total);
      expect(how).not.toBe("spread");
      people.forEach((one, index) => {
        const away = Number(parts[index] * whole - total * one.weight);
        expect(parts[index] > 0n).toBe(true);
        expect(Math.abs(away)).toBeLessThanOrEqual(
          roundingLimit(people.length) * Number(whole),
        );
        people.forEach((other, at) => {
          if (how === "payer" && [one.id, other.id].includes(payer)) return;
          if (one.weight === other.weight) expect(parts[index]).toBe(parts[at]);
          if (one.weight < other.weight)
            expect(parts[index] <= parts[at]).toBe(true);
        });
      });
    }
  });
  it("responde al instante con muchas personas distintas", () => {
    const people = some(60).map((one, index) => ({
      id: one,
      weight: BigInt(1000 + 37 * (index >> 1)),
    }));
    const start = performance.now();
    fairSplit(1234567n, people, id(1));
    fairSplit(1234560n, people, id(1));
    expect(performance.now() - start).toBeLessThan(500);
  });
});
