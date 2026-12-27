import { equalSplit, parseMoney, type Currency } from "./money.ts";

/** What was read and how it is shared, kept so that later changes do not lose it. */
export type ChatReading = {
  lines: { item: string; amount: string; marked: boolean }[];
  parts: {
    what: string;
    /** «MARKED» is the sum of the marked lines; null is what is left. */
    amount: string | null;
    who: "EVERYONE" | "EVERYONE_EXCEPT" | "ONLY";
    people: string[];
  }[];
};
/** Shared by the browser and the server. Nothing here is a saved expense. */
export type ChatExpense = {
  description: string;
  /** Empty when unknown: the person completes it, it is never guessed. */
  spentOn: string;
  amount: string;
  currency: Currency | "";
  payerId: string;
  beneficiaries: string[];
  /** Null means an equal split, calculated by the app and not by the model. */
  customAmounts: Record<string, string> | null;
  reading?: ChatReading;
  warnings: ("NON_EXPENSE_MOVEMENT" | "INCONSISTENT_TOTALS")[];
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
export type ChatReply = { reply: string; expenses: ChatExpense[] };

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
      for (const share of equalSplit(known[index] ?? rest, part.people))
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
    return (
      parseMoney(total) -
      printed.reduce(
        (sum, value) =>
          value.startsWith("-")
            ? sum - parseMoney(value.slice(1))
            : sum + (/^0+([.,]0+)?$/.test(value) ? 0n : parseMoney(value)),
        0n,
      )
    );
  } catch {
    return null;
  }
}
/** Empty when nothing readable is marked, so the person has to fill it in. */
export function markedTotal(lines: ChatReading["lines"]) {
  const missing = gap(
    "0.01",
    lines.filter((line) => line.marked).map((line) => line.amount),
  );
  return missing === null || missing >= 0n ? "" : decimal(1n - missing);
}
/** Who pays and how much, for whoever takes part now. Null amounts: equal parts. */
export function readingShares(
  total: string,
  reading: ChatReading,
  everyone: string[],
): { beneficiaries: string[]; customAmounts: Record<string, string> | null } {
  const parts = reading.parts
    .map((part) => ({
      amount:
        part.amount === "MARKED" ? markedTotal(reading.lines) : part.amount,
      people: everyone.filter(
        (id) =>
          part.who === "EVERYONE" ||
          part.people.includes(id) === (part.who === "ONLY"),
      ),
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
    customAmounts: custom ? shareAmounts(total, parts) : null,
  };
}
function sameMoney(one: string, other: string) {
  try {
    return parseMoney(one) === parseMoney(other);
  } catch {
    return false;
  }
}
