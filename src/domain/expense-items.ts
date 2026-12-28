import { parseMoney, type Split } from "./money.ts";

/** One line of an expense, as it is saved with it. */
export type ExpenseItem = {
  name: string;
  /** Only what is shared in proportion, such as a discount, can be negative. */
  amountMinor: string;
  /** Empty: a tip, a service charge or a discount, in proportion to what each one had. */
  participantIds: string[];
};
export const ITEM_LIMITS = { items: 100, name: 120 } as const;

/** The same with words, so that it still holds when people come and go. */
export type DraftItem = {
  name: string;
  /** As written: it may be wrong until the person corrects it. */
  amount: string;
  /** Pointed out by hand on the receipt. */
  marked: boolean;
  /** Shared in proportion to what each one had. */
  extra: boolean;
  who: "EVERYONE" | "EVERYONE_EXCEPT" | "ONLY";
  people: string[];
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const gcd = (one: bigint, other: bigint): bigint =>
  other ? gcd(other, one % other) : one;
const sum = (values: bigint[]) => values.reduce((all, one) => all + one, 0n);

/** Divides without losing a cent: whoever is closest to the next one gets it. */
function apportion(total: bigint, weights: bigint[]) {
  const whole = sum(weights);
  const parts = weights.map((weight) => (total * weight) / whole);
  let left = total - sum(parts);
  const order = weights
    .map((weight, index) => ({ index, rest: (total * weight) % whole }))
    .sort((a, b) =>
      a.rest === b.rest ? a.index - b.index : a.rest > b.rest ? -1 : 1,
    );
  for (const { index } of order) {
    if (!left) break;
    parts[index] += 1n;
    left -= 1n;
  }
  return parts;
}
/** What each person had, over one common denominator. */
function had(items: ExpenseItem[]) {
  const own = items.filter((item) => item.participantIds.length);
  const base = own.reduce((all, item) => {
    const count = BigInt(item.participantIds.length);
    return (all / gcd(all, count)) * count;
  }, 1n);
  const ids = [...new Set(own.flatMap((item) => item.participantIds))].sort();
  const of = (item: ExpenseItem, id: string) =>
    item.participantIds.includes(id)
      ? (BigInt(item.amountMinor) * base) / BigInt(item.participantIds.length)
      : 0n;
  return { own, base, ids, of };
}
export const itemsTotal = (items: ExpenseItem[]) =>
  sum(items.map((item) => BigInt(item.amountMinor)));

/** Exact part of each person. Empty when nobody has been assigned anything. */
export function itemShares(items: ExpenseItem[]): Split[] {
  const { own, ids, of } = had(items);
  const total = itemsTotal(items);
  if (!ids.length || total <= 0n) return [];
  const weights = ids.map((id) => sum(own.map((item) => of(item, id))));
  const parts = apportion(total, weights);
  return ids.map((participantId, index) => ({
    participantId,
    amountMinor: parts[index],
  }));
}
/** One person's part line by line, adding up to exactly what they pay. */
export function itemDetail(items: ExpenseItem[], id: string) {
  const { own, base, of } = had(items);
  const share = itemShares(items).find((part) => part.participantId === id);
  const mine = own.filter((item) => item.participantIds.includes(id));
  if (!share || !mine.length) return [];
  const weights = mine.map((item) => of(item, id));
  const extras = items.filter((item) => !item.participantIds.length);
  const eaten = extras.length
    ? (sum(weights) * 2n + base) / (base * 2n)
    : share.amountMinor;
  const parts = apportion(eaten, weights);
  return [
    ...mine.map((item, index) => ({
      name: item.name,
      amountMinor: parts[index],
    })),
    ...(extras.length
      ? [
          {
            name: extras.map((item) => item.name).join(" y "),
            amountMinor: share.amountMinor - eaten,
          },
        ]
      : []),
  ];
}
/** Nearest cent, only to show it. */
export const each = (amount: bigint, people: number) =>
  (amount * 2n + BigInt(people)) / BigInt(people * 2);

/** Whether the items can be saved with an expense: they explain it exactly. */
export function validItems(
  value: unknown,
  amountMinor: string,
  splits: { participantId: string; amountMinor: string }[],
): value is ExpenseItem[] {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > ITEM_LIMITS.items ||
    !value.every(
      (item) =>
        item !== null &&
        typeof item === "object" &&
        Object.keys(item).every((key) =>
          ["name", "amountMinor", "participantIds"].includes(key),
        ) &&
        typeof item.name === "string" &&
        !!item.name.trim() &&
        item.name.length <= ITEM_LIMITS.name &&
        typeof item.amountMinor === "string" &&
        /^-?[1-9][0-9]{0,13}$/.test(item.amountMinor) &&
        Array.isArray(item.participantIds) &&
        item.participantIds.length <= 200 &&
        new Set(item.participantIds).size === item.participantIds.length &&
        item.participantIds.every(
          (id: unknown) => typeof id === "string" && uuid.test(id),
        ) &&
        !(item.participantIds.length && item.amountMinor.startsWith("-")),
    )
  )
    return false;
  const items = value as ExpenseItem[];
  if (itemsTotal(items).toString() !== amountMinor) return false;
  // Without people it is only the list of what was bought.
  if (items.every((item) => !item.participantIds.length)) return true;
  const { own, ids, of } = had(items);
  if (
    ids.length !== splits.length ||
    splits.some((part) => !/^[1-9][0-9]{0,13}$/.test(part.amountMinor))
  )
    return false;
  const total = BigInt(amountMinor);
  const weights = ids.map((id) => sum(own.map((item) => of(item, id))));
  const whole = sum(weights);
  const parts = ids.map((id, index) => {
    const part = splits.find((one) => one.participantId === id);
    return {
      cent: BigInt(part?.amountMinor ?? 0) - (total * weights[index]) / whole,
      rest: (total * weights[index]) % whole,
    };
  });
  // The cents left over belong to whoever is closest to the next one. Among
  // equals anyone will do: the ids that decided it change with the place.
  return (
    parts.every(({ cent }) => cent === 0n || cent === 1n) &&
    sum(splits.map((part) => BigInt(part.amountMinor))) === total &&
    parts.every(
      (one) =>
        one.cent === 0n ||
        parts.every((other) => other.cent === 1n || other.rest <= one.rest),
    )
  );
}

/** A tip or a charge: it can go in proportion or have its own people. */
export const isCharge = (item: Pick<DraftItem, "name" | "extra" | "amount">) =>
  !item.amount.trim().startsWith("-") &&
  (item.extra || /^\s*(propina|servicio|recargo)/i.test(item.name));

export const everyoneItem = (
  name: string,
  amount: string,
  extra = false,
): DraftItem => ({
  name,
  amount,
  marked: false,
  extra,
  who: "EVERYONE",
  people: [],
});
/** Who pays it, among the people of the expense. */
export const itemPeople = (
  item: Pick<DraftItem, "who" | "people">,
  everyone: string[],
) =>
  everyone.filter(
    (id) =>
      item.who === "EVERYONE" ||
      item.people.includes(id) === (item.who === "ONLY"),
  );
/** Said the shortest way: «todos», «todos menos…» or «solo…». */
export function choose(
  ids: string[],
  everyone: string[],
): Pick<DraftItem, "who" | "people"> {
  const out = everyone.filter((id) => !ids.includes(id));
  return !out.length
    ? { who: "EVERYONE", people: [] }
    : out.length < ids.length
      ? { who: "EVERYONE_EXCEPT", people: out }
      : { who: "ONLY", people: everyone.filter((id) => ids.includes(id)) };
}
/** Cents of a written amount, with sign; null when it cannot be read. */
export function signed(text: string): bigint | null {
  const value = text.trim();
  try {
    return value.startsWith("-")
      ? -parseMoney(value.slice(1).trim())
      : parseMoney(value);
  } catch {
    return null;
  }
}
/** Sum of the lines; null while one of them cannot be read. */
export function draftTotal(items: Pick<DraftItem, "amount">[]) {
  const values = items.map((item) => signed(item.amount));
  return values.includes(null) ? null : sum(values as bigint[]);
}
/** Ready to be saved, or null when something is still missing. */
export function settledItems(
  items: DraftItem[],
  everyone: string[],
): ExpenseItem[] | null {
  const ready = items.map((item) => ({
    name: item.name.trim(),
    amountMinor: signed(item.amount)?.toString() ?? "",
    participantIds: item.extra ? [] : itemPeople(item, everyone),
  }));
  return ready.length &&
    ready.length <= ITEM_LIMITS.items &&
    ready.some((item) => item.participantIds.length) &&
    ready.every(
      (item, index) =>
        item.name &&
        item.name.length <= ITEM_LIMITS.name &&
        item.amountMinor &&
        (items[index].extra ||
          (item.participantIds.length && !item.amountMinor.startsWith("-"))),
    )
    ? ready
    : null;
}
/** Saved items back into words. */
export const draftItems = (
  items: ExpenseItem[],
  everyone: string[],
): DraftItem[] => {
  const informative = items.every((item) => !item.participantIds.length);
  return items.map((item) => {
    const value = BigInt(item.amountMinor);
    const size = value < 0n ? -value : value;
    return {
      name: item.name,
      amount: `${value < 0n ? "-" : ""}${size / 100n}.${(size % 100n).toString().padStart(2, "0")}`,
      marked: false,
      extra: informative ? value < 0n : !item.participantIds.length,
      ...(item.participantIds.length
        ? choose(item.participantIds, everyone)
        : { who: "EVERYONE" as const, people: [] }),
    };
  });
};
