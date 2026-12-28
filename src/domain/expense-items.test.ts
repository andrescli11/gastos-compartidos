import { describe, expect, it } from "vitest";
import {
  choose,
  draftItems,
  each,
  everyoneItem,
  itemDetail,
  itemShares,
  settledItems,
  validItems,
  type ExpenseItem,
} from "./expense-items";
import { equalSplit } from "./money";

const id = (n: number) =>
  `10000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const all = Array.from({ length: 8 }, (_, index) => id(index + 1));
const item = (
  name: string,
  amountMinor: string,
  participantIds: string[] = [],
): ExpenseItem => ({ name, amountMinor, participantIds });
const total = (items: ExpenseItem[]) =>
  itemShares(items).reduce((sum, part) => sum + part.amountMinor, 0n);

describe("ítems de un gasto", () => {
  it("reparte cada ítem entre quienes lo pagan", () => {
    const rest = all.slice(2);
    const items = [
      item("Ceviche", "6000", rest),
      item("Pulpo", "7500", rest),
      item("Chicharrón", "4500", rest),
      item("Arroz", "9000", all),
      item("Lomo", "8500", all),
      item("Chicha", "4000", all),
      item("Postres", "2500", all),
    ];
    const shares = itemShares(items);
    expect(shares.map((part) => part.amountMinor)).toEqual([
      3000n,
      3000n,
      ...rest.map(() => 6000n),
    ]);
  });
  it("con todos en todo coincide con partes iguales, céntimo a céntimo", () => {
    for (const [one, two] of [
      ["1", "7"],
      ["3333", "1001"],
      ["10", "99"],
    ])
      for (let count = 1; count <= 8; count++) {
        const ids = all.slice(0, count);
        const items = [item("a", one, ids), item("b", two, ids)];
        expect(itemShares(items)).toEqual(
          equalSplit(BigInt(one) + BigInt(two), ids),
        );
      }
  });
  it("la propina y el descuento siguen lo que consumió cada uno", () => {
    const items = [
      item("Lomo", "3000", [id(1)]),
      item("Sopa", "1000", [id(2)]),
      item("Propina o servicio", "400"),
    ];
    expect(itemShares(items).map((part) => part.amountMinor)).toEqual([
      3300n,
      1100n,
    ]);
    items[2] = item("Descuento", "-400");
    expect(itemShares(items).map((part) => part.amountMinor)).toEqual([
      2700n,
      900n,
    ]);
  });
  it("nunca pierde ni inventa un céntimo y el detalle suma la parte", () => {
    let seed = 7;
    const random = (max: number) =>
      (seed = (seed * 1103515245 + 12345) % 2147483648) % max;
    for (let round = 0; round < 300; round++) {
      const items = Array.from({ length: 1 + random(9) }, (_, index) => {
        const ids = all.filter(() => random(2));
        return item(
          `i${index}`,
          String(100 + random(20000)),
          ids.length ? ids : [all[random(8)]],
        );
      });
      if (random(2)) items.push(item("Propina", String(1 + random(900))));
      const expected = items.reduce(
        (sum, value) => sum + BigInt(value.amountMinor),
        0n,
      );
      expect(total(items)).toBe(expected);
      for (const share of itemShares(items))
        expect(
          itemDetail(items, share.participantId).reduce(
            (sum, line) => sum + line.amountMinor,
            0n,
          ),
        ).toBe(share.amountMinor);
    }
  });
  it("solo acepta ítems que explican el gasto exactamente", () => {
    const items = [item("a", "300", [id(1)]), item("b", "200", [id(2)])];
    const splits = [
      { participantId: id(1), amountMinor: "300" },
      { participantId: id(2), amountMinor: "200" },
    ];
    expect(validItems(items, "500", splits)).toBe(true);
    expect(validItems(items, "501", splits)).toBe(false);
    expect(validItems(items, "500", [...splits].reverse())).toBe(true);
    expect(
      validItems(items, "500", [
        { participantId: id(1), amountMinor: "250" },
        { participantId: id(2), amountMinor: "250" },
      ]),
    ).toBe(false);
    // Only the list, with amounts written by hand.
    expect(
      validItems([item("a", "300"), item("b", "200")], "500", [
        { participantId: id(1), amountMinor: "500" },
      ]),
    ).toBe(true);
    for (const wrong of [
      [],
      null,
      [item("", "500")],
      [item("a", "0")],
      [item("a", "5.00")],
      [item("a", "500", ["x"])],
      [item("a", "500", [id(1), id(1)])],
      [{ ...item("a", "500"), other: 1 }],
      [item("a", "700", [id(1)]), item("b", "-200", [id(1)])],
    ])
      expect(
        validItems(wrong, "500", [
          { participantId: id(1), amountMinor: "500" },
        ]),
      ).toBe(false);
  });
  it("dice quién paga de la forma más corta y vuelve igual al leerlo", () => {
    expect(choose(all, all)).toEqual({ who: "EVERYONE", people: [] });
    expect(choose(all.slice(2), all)).toEqual({
      who: "EVERYONE_EXCEPT",
      people: all.slice(0, 2),
    });
    expect(choose([id(2), id(1)], all)).toEqual({
      who: "ONLY",
      people: [id(1), id(2)],
    });
    const drafts = [
      { ...everyoneItem("Pulpo", "75.00"), ...choose(all.slice(2), all) },
      everyoneItem("Chicha", "40.00"),
      everyoneItem("Descuento", "-5.00", true),
    ];
    const saved = settledItems(drafts, all)!;
    expect(saved[2]).toEqual(item("Descuento", "-500"));
    expect(draftItems(saved, all)).toEqual(drafts);
    expect(settledItems([everyoneItem("x", "")], all)).toBeNull();
    expect(settledItems([everyoneItem("x", "-3.00")], all)).toBeNull();
    expect(settledItems([everyoneItem("", "3.00")], all)).toBeNull();
    expect(each(7500n, 8)).toBe(938n);
  });
  it("acepta el céntimo sobrante en cualquiera de los que empatan", () => {
    // The same person has another id in each place where the expense is seen.
    const items = [item("Cena", "1000", all.slice(0, 3))];
    const part = (...amounts: string[]) =>
      amounts.map((amountMinor, index) => ({
        participantId: all[index],
        amountMinor,
      }));
    for (const amounts of [
      ["334", "333", "333"],
      ["333", "334", "333"],
      ["333", "333", "334"],
    ])
      expect(validItems(items, "1000", part(...amounts))).toBe(true);
    for (const amounts of [
      ["335", "333", "332"],
      ["333", "333", "333"],
      ["334", "334", "333"],
      ["500", "250", "250"],
    ])
      expect(validItems(items, "1000", part(...amounts))).toBe(false);
    // 83.83, 83.83 and 33.33: the two cents have an owner here.
    const uneven = [
      item("Vino", "101", all.slice(0, 2)),
      item("Pan", "100", all.slice(0, 3)),
    ];
    expect(validItems(uneven, "201", part("84", "84", "33"))).toBe(true);
    expect(validItems(uneven, "201", part("84", "83", "34"))).toBe(false);
  });
});
