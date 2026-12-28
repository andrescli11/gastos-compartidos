import { describe, expect, it } from "vitest";
import { placePeople, planGroup, type ChatExpense } from "./expense-chat";

const expense: ChatExpense = {
  description: "Cena",
  spentOn: "2026-12-26",
  amount: "90",
  currency: "PEN",
  payerId: "nuevo:0",
  items: [],
  byItem: false,
  parts: [
    { what: "", amount: null, who: "ONLY", people: ["libre:2", "nuevo:0"] },
  ],
  told: { payer: true, split: true },
  warnings: [],
};
const people = [
  { id: "hugo", unnamed: false },
  { id: "p2", unnamed: true },
  { id: "p3", unnamed: true },
];

describe("personas de un gasto repartido", () => {
  it("un nombre nuevo ocupa el lugar de alguien sin nombre", () => {
    expect(
      planGroup(people, { total: 4, names: ["Inés"], removed: [] }, []),
    ).toEqual({ named: ["hugo"], unnamed: ["p2"], missing: 0 });
    expect(
      planGroup(people, { total: 8, names: [], removed: [] }, []),
    ).toMatchObject({ unnamed: ["p2", "p3"], missing: 4 });
  });
  it("quien sale no se repone, aunque se repita el total anterior", () => {
    for (const total of [null, 4])
      expect(
        planGroup(people, { total, names: [], removed: ["hugo"] }, []),
      ).toEqual({ named: [], unnamed: ["p2", "p3"], missing: 0 });
  });
  it("alcanza para todas las personas que se mencionan", () => {
    const plan = planGroup([], { total: 2, names: ["Inés"], removed: [] }, [
      expense,
    ]);
    expect(plan).toEqual({ named: [], unnamed: [], missing: 2 });
    expect(placePeople(expense, ["ines"], ["x", "y"])).toMatchObject({
      payerId: "ines",
      parts: [{ people: ["y", "ines"] }],
    });
  });
});
