import type { Currency } from "../domain/money.ts";
import { groupBalances } from "./group-balances.ts";
import { parsePaymentContext } from "./payment-repository.ts";

export type MovedBalance = {
  id: string;
  name: string;
  currency: Currency;
  beforeMinor: string;
  afterMinor: string;
};
/** As PostgreSQL returns it: what is owed between two people, and netted books. */
type Raw = {
  people: MovedBalance[];
  books: { before: unknown; after: unknown }[];
  /** The account behind each participant of a netted space. */
  members: Record<string, { id: string; name: string }>;
};

/** The balances that would change, adding the netted spaces as Inicio does. */
export function movedBalances(raw: Raw): MovedBalance[] {
  const totals = new Map<
    string,
    {
      id: string;
      name: string;
      currency: Currency;
      before: bigint;
      after: bigint;
    }
  >();
  const add = (
    { id, name }: { id: string; name: string },
    currency: Currency,
    before: bigint,
    after: bigint,
  ) => {
    const key = `${id} ${currency}`;
    const row = totals.get(key) ?? {
      id,
      name,
      currency,
      before: 0n,
      after: 0n,
    };
    row.before += before;
    row.after += after;
    totals.set(key, row);
  };
  for (const row of raw.people)
    add(row, row.currency, BigInt(row.beforeMinor), BigInt(row.afterMinor));
  for (const book of raw.books)
    for (const side of ["before", "after"] as const)
      for (const row of groupBalances(
        { id: "", name: "" },
        parsePaymentContext(book[side]),
        new Map(),
      )) {
        const person = raw.members[row.id];
        if (!person) continue;
        for (const currency of ["PEN", "USD"] as const) {
          const amount = BigInt(row[currency]);
          add(
            person,
            currency,
            side === "before" ? amount : 0n,
            side === "after" ? amount : 0n,
          );
        }
      }
  return [...totals.values()]
    .filter((row) => row.before !== row.after)
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, "es", { numeric: true }) ||
        a.currency.localeCompare(b.currency),
    )
    .map(({ before, after, ...row }) => ({
      ...row,
      beforeMinor: before.toString(),
      afterMinor: after.toString(),
    }));
}
