import { describe, expect, it } from "vitest";
import {
  gatherGroup,
  placePeople,
  planGroup,
  type ChatExpense,
} from "./expense-chat";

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

  it("los mismos nombres en varios grupos de archivos son una sola persona", () => {
    const all = {
      total: null as number | null,
      names: [] as string[],
      removed: [] as string[],
    };
    const read = (names: string[], total: number | null) =>
      gatherGroup(
        [
          {
            ...expense,
            payerId: "nuevo:0",
            parts: [
              { what: "", amount: null, who: "ONLY", people: ["nuevo:1", "x"] },
            ],
          },
        ],
        { names, total, removed: ["r"] },
        all,
      )[0];
    read(["Inés", "Hugo"], null);
    const second = read(["hugo", "Lía"], 4);
    expect(all).toEqual({
      total: 4,
      names: ["Inés", "Hugo", "Lía"],
      removed: ["r"],
    });
    expect(second.payerId).toBe("nuevo:1");
    expect(second.parts[0].people).toEqual(["nuevo:2", "x"]);
  });
});
