import { describe, expect, it } from "vitest";
import { confirmedPuts, invitedShares, type Invite } from "./invite.ts";

const person = (
  id: string,
  choice: Invite["list"][number]["choice"] = null,
  more: Partial<Invite["list"][number]> = {},
) => ({
  id,
  name: id,
  owner: id === "ana",
  me: false,
  joined: true,
  ready: !!choice,
  choice,
  ...more,
});
const expense = (items: [string, string, boolean?][] = []) => ({
  description: "Cena",
  place: null,
  spentOn: "2026-12-10",
  amountMinor: "24000",
  currency: "PEN" as const,
  items: items.map(([name, amountMinor, extra = false]) => ({
    name,
    amountMinor,
    extra,
  })),
});
const dinner = expense([
  ["Ceviche", "4500"],
  ["Lomo", "5400"],
  ["Arroz", "5400"],
  ["Jarra", "2700"],
  ["Cervezas", "3600"],
  ["Propina", "2400", true],
]);
const of = (
  result: ReturnType<typeof invitedShares>,
): Record<string, bigint> => ({
  ...Object.fromEntries(result.shares),
  missing: result.missing,
});
const sum = (result: ReturnType<typeof invitedShares>) =>
  [...result.shares.values()].reduce((a, b) => a + b, result.missing);

describe("reparto por invitación", () => {
  const items = {
    mode: "items" as const,
    people: 4,
    expense: dinner,
    list: [
      person("ana", { items: [1, 3] }),
      person("bruno", { items: [0, 3, 4] }),
      person("carla"),
    ],
  };
  it("por ítem: divide lo que marcaron varios y dice qué falta, con su propina", () => {
    const now = invitedShares(items);
    expect(sum(now)).toBe(24000n);
    expect(of(now)).toEqual({
      ana: 7500n,
      bruno: 10500n,
      carla: 0n,
      missing: 6000n,
    });
    expect(now.left).toEqual(["Arroz", "Propina"]);
  });
  it("lo que falta puede ser de una persona o de todos", () => {
    expect(of(invitedShares(items, { to: "carla" }))).toEqual({
      ana: 7500n,
      bruno: 10500n,
      carla: 6000n,
      missing: 0n,
    });
    const all = invitedShares(items, "all");
    expect(of(all)).toEqual({
      ana: 9500n,
      bruno: 12500n,
      carla: 2000n,
      missing: 0n,
    });
    expect(all.items![2].participantIds).toEqual(["ana", "bruno", "carla"]);
  });
  it("por monto: queda por repartir lo que nadie indicó", () => {
    const amounts = {
      mode: "amount" as const,
      people: null,
      expense: expense(),
      list: [
        person("ana", { amount: "7000" }),
        person("bruno", { amount: "8000" }),
      ],
    };
    expect(of(invitedShares(amounts))).toEqual({
      ana: 7000n,
      bruno: 8000n,
      missing: 9000n,
    });
    expect(of(invitedShares(amounts, "all"))).toEqual({
      ana: 11500n,
      bruno: 12500n,
      missing: 0n,
    });
    const cent = { ...amounts, list: [...amounts.list] };
    cent.list[1] = person("bruno", { amount: "16999" });
    expect(sum(invitedShares(cent, "all"))).toBe(24000n);
  });
  it("partes iguales: con la cantidad definida o entre quienes se unan", () => {
    const equal = {
      mode: "equal" as const,
      people: null as number | null,
      expense: expense(),
      list: ["ana", "bruno", "carla"].map((id) => person(id)),
    };
    expect(of(invitedShares(equal))).toEqual({
      ana: 8000n,
      bruno: 8000n,
      carla: 8000n,
      missing: 0n,
    });
    const four = { ...equal, people: 4 };
    expect(of(invitedShares(four)).missing).toBe(6000n);
    expect(of(invitedShares(four, { to: "ana" })).ana).toBe(12000n);
    expect(of(invitedShares(four, "all")).ana).toBe(8000n);
  });
  it("lo que puso cada uno suma el total", () => {
    const list = [
      person("ana"),
      person("bruno", null, { putMinor: "10000", putState: "confirmed" }),
      person("carla", null, { putMinor: "500", putState: "rejected" }),
    ];
    expect(confirmedPuts({ list, expense: dinner })).toEqual([
      { participantId: "ana", amountMinor: "14000" },
      { participantId: "bruno", amountMinor: "10000" },
    ]);
    expect(confirmedPuts({ list: [list[0]], expense: dinner })).toBeUndefined();
  });
});
