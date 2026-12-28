import { expect, test } from "vitest";
import { movedBalances } from "./move-preview.ts";

const [ana, beto, caro] = [1, 2, 3].map(
  (n) => `10000000-0000-4000-8000-00000000000${n}`,
);
const pair = (id: string, name: string, before: number, after: number) => ({
  id,
  name,
  currency: "PEN" as const,
  beforeMinor: String(before),
  afterMinor: String(after),
});

test("solo quedan los saldos que cambian, por persona y moneda", () => {
  expect(
    movedBalances({
      people: [
        pair(caro, "Caro", 1500, 0),
        pair(beto, "Beto", 700, 700),
        { ...pair(caro, "Caro", 0, 900), currency: "USD" },
        // The same person in another book makes up for it.
        pair(ana, "Ana", 500, 0),
        pair(ana, "Ana", 0, 500),
      ],
      books: [],
      members: {},
    }),
  ).toEqual([
    pair(caro, "Caro", 1500, 0),
    { ...pair(caro, "Caro", 0, 900), currency: "USD" },
  ]);
});
