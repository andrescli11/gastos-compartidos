import { equalSplit, parseMoney, type Currency } from "./money.ts";
import {
  itemPeople,
  itemShares,
  itemsTotal,
  settledItems,
  signed,
  type DraftItem,
} from "./expense-items.ts";

/** Part of an expense that is shared by amounts and not by items. */
export type ChatPart = {
  what: string;
  /** Null is what is left. */
  amount: string | null;
  who: DraftItem["who"];
  people: string[];
};
/** Shared by the browser and the server. Nothing here is a saved expense. */
export type ChatExpense = {
  description: string;
  /** Empty when unknown: the person completes it, it is never guessed. */
  spentOn: string;
  amount: string;
  currency: Currency | "";
  payerId: string;
  /** What the document lists, if there is one. */
  items: DraftItem[];
  /** Each item is paid by its own people; otherwise `parts` says who pays. */
  byItem: boolean;
  parts: ChatPart[];
  /** What the person said; the rest is a guess and is shown as such. */
  told: { payer: boolean; split: boolean };
  warnings: ("NON_EXPENSE_MOVEMENT" | "INCONSISTENT_TOTALS")[];
};
/**
 * Who takes part in a one-off expense. They may not exist yet, so the expenses
 * point to them as «nuevo:0» (first new name) or «libre:1» (first unnamed one).
 */
export type ChatGroup = {
  /** Counting whoever writes; null when it was not said. */
  total: number | null;
  names: string[];
  removed: string[];
};
export type ChatFile = {
  name: string;
  kind: "image" | "pdf" | "excel" | "text";
  /** Base64 content. */
  data: string;
};
export type ChatMessage = { role: "user" | "assistant"; text: string };
export type ChatRequest = {
  messages: ChatMessage[];
  drafts: ChatExpense[];
  files: ChatFile[];
  /** Who takes part, when the ledger has more people than this expense. */
  people?: string[];
};
export type ChatReply = {
  reply: string;
  expenses: ChatExpense[];
  group?: ChatGroup;
};

export const CHAT_LIMITS = {
  files: 6,
  /** Total for the conversation; base64 must fit in Vercel's 4.5 MB request. */
  bytes: 3 * 1024 * 1024,
  message: 2000,
  messages: 30,
  expenses: 60,
  fileText: 60_000,
} as const;

export const decimal = (minor: bigint) =>
  `${minor / 100n}.${(minor % 100n).toString().padStart(2, "0")}`;
/** Exact amounts per person; empty when the parts are not enough to know them. */
function shareAmounts(
  total: string,
  parts: { amount: string | null; people: string[] }[],
  payerId?: string,
) {
  const shares = new Map<string, bigint>();
  const ids = [...new Set(parts.flatMap((part) => part.people))];
  try {
    const known = parts.map((part) =>
      part.amount === null ? null : parseMoney(part.amount),
    );
    if (known.filter((amount) => amount === null).length > 1) throw new Error();
    const rest =
      parseMoney(total) -
      known.reduce<bigint>((sum, amount) => sum + (amount ?? 0n), 0n);
    parts.forEach((part, index) => {
      for (const share of equalSplit(
        known[index] ?? rest,
        part.people,
        payerId,
      ))
        shares.set(
          share.participantId,
          (shares.get(share.participantId) ?? 0n) + share.amountMinor,
        );
    });
  } catch {
    return Object.fromEntries(ids.map((id) => [id, ""]));
  }
  return Object.fromEntries(ids.map((id) => [id, decimal(shares.get(id)!)]));
}
/** Difference between a document's total and its lines; null if unreadable. */
export function gap(total: string, printed: string[]) {
  if (!total || !printed.length) return 0n;
  try {
    return printed.reduce((left, text) => {
      const value = /^-?0+([.,]0+)?$/.test(text) ? 0n : signed(text);
      if (value === null) throw new Error();
      return left - value;
    }, parseMoney(total));
  } catch {
    return null;
  }
}
/** Who pays and how much, for whoever takes part now. Null amounts: equal parts. */
export function partShares(
  total: string,
  given: ChatPart[],
  everyone: string[],
  payerId?: string,
): { beneficiaries: string[]; customAmounts: Record<string, string> | null } {
  const parts = given
    .map((part) => ({
      amount: part.amount,
      people: itemPeople(part, everyone),
    }))
    .filter((part) => part.people.length || part.amount !== null);
  const beneficiaries = [...new Set(parts.flatMap((part) => part.people))];
  if (!beneficiaries.length)
    return { beneficiaries: everyone, customAmounts: null };
  // One part below the total is an incomplete split, not the whole expense.
  const custom =
    parts.length > 1 ||
    (parts[0].amount !== null && !sameMoney(parts[0].amount, total));
  return {
    beneficiaries,
    customAmounts: custom ? shareAmounts(total, parts, payerId) : null,
  };
}
/** Who pays and how much, by items or by parts. */
export function chatShares(
  expense: Pick<ChatExpense, "amount" | "items" | "byItem" | "parts"> & {
    payerId?: string;
  },
  everyone: string[],
): { beneficiaries: string[]; customAmounts: Record<string, string> | null } {
  if (!expense.byItem)
    return partShares(expense.amount, expense.parts, everyone, expense.payerId);
  const saved = settledItems(expense.items, everyone);
  // Items that do not explain the total say nothing about what each one pays.
  const shares =
    saved && signed(expense.amount) === itemsTotal(saved)
      ? itemShares(saved, expense.payerId)
      : [];
  const beneficiaries = everyone.filter((id) =>
    expense.items.some(
      (item) => !item.extra && itemPeople(item, everyone).includes(id),
    ),
  );
  return {
    beneficiaries,
    customAmounts: Object.fromEntries(
      beneficiaries.map((id) => {
        const share = shares.find((part) => part.participantId === id);
        return [id, share ? decimal(share.amountMinor) : ""];
      }),
    ),
  };
}
function sameMoney(one: string, other: string) {
  try {
    return parseMoney(one) === parseMoney(other);
  } catch {
    return false;
  }
}

/** Who stays in a one-off expense and how many unnamed people are missing. */
export function planGroup(
  current: { id: string; unnamed: boolean }[],
  group: ChatGroup,
  expenses: ChatExpense[],
) {
  const kept = current.filter((person) => !group.removed.includes(person.id));
  const named = kept.filter((person) => !person.unnamed);
  const free = kept.filter((person) => person.unnamed);
  const used = expenses.flatMap((expense) => [
    expense.payerId,
    ...[...expense.items, ...expense.parts].flatMap((part) => part.people),
  ]);
  // The assistant may speak of the third unnamed person before there are three.
  const last = used.reduce((most, id) => {
    const at = free.findIndex((person) => person.id === id);
    return Math.max(most, at + 1, Number(/^libre:(\d+)$/.exec(id)?.[1] ?? 0));
  }, 0);
  const people = named.length + group.names.length;
  // A new name takes the place of somebody who had none.
  // The same total as before says nothing when somebody leaves or arrives.
  const told =
    group.total === current.length + 1 && kept.length < current.length
      ? null
      : group.total;
  const total = Math.min(
    50,
    Math.max(2, people + 1 + last, told ?? kept.length + 1),
  );
  const missing = Math.max(0, total - 1 - people);
  const unnamed = free.slice(0, missing).map((person) => person.id);
  return {
    named: named.map((person) => person.id),
    unnamed,
    missing: missing - unnamed.length,
  };
}
/** Puts the real people where the assistant left a mark. */
export function placePeople(
  expense: ChatExpense,
  created: string[],
  unnamed: string[],
): ChatExpense {
  const real = (id: string) => {
    const [, kind, number] = /^(nuevo|libre):(\d+)$/.exec(id) ?? [];
    return !kind
      ? id
      : ((kind === "nuevo" ? created[+number] : unnamed[+number - 1]) ?? "");
  };
  const place = <T extends { people: string[] }>(part: T): T => ({
    ...part,
    people: part.people.map(real).filter(Boolean),
  });
  return {
    ...expense,
    payerId: real(expense.payerId),
    items: expense.items.map(place),
    parts: expense.parts.map(place),
  };
}
