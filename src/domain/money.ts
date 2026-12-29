import { fairSplit } from "./fair-split.ts";

export type Currency = "PEN" | "USD";
export type Split = { participantId: string; amountMinor: bigint };

/** Decimal humano sin separadores de miles. Nunca pasa por Number. */
export function parseMoney(value: string): bigint {
  if (value !== value.trim() || !/^\d{1,12}([.,]\d{1,2})?$/.test(value))
    throw new Error(
      "Introduce un importe positivo con hasta dos decimales, sin miles.",
    );
  const [whole, decimals = ""] = value.replace(",", ".").split(".");
  const amount = BigInt(whole) * 100n + BigInt(decimals.padEnd(2, "0"));
  if (amount <= 0n) throw new Error("El importe debe ser mayor que cero.");
  return amount;
}

export function formatMoney(amount: bigint, currency: Currency): string {
  const absolute = amount < 0n ? -amount : amount;
  return `${amount < 0n ? "-" : ""}${currency === "PEN" ? "S/" : "US$"} ${absolute / 100n}.${(absolute % 100n).toString().padStart(2, "0")}`;
}

function validateParticipants(ids: readonly string[]) {
  if (
    !ids.length ||
    ids.some((id) => !id.trim()) ||
    new Set(ids).size !== ids.length
  )
    throw new Error("Selecciona beneficiarios únicos y válidos.");
}

/** The cents left over go to whoever paid, when they take part. */
export function equalSplit(
  amount: bigint,
  ids: readonly string[],
  payerId?: string,
): Split[] {
  validateParticipants(ids);
  const count = BigInt(ids.length);
  if (amount < count)
    throw new Error("Cada beneficiario debe recibir al menos un céntimo.");
  const people = [...ids].sort().map((id) => ({ id, weight: 1n }));
  const { amounts } = fairSplit(amount, people, payerId);
  return people.map(({ id }, index) => ({
    participantId: id,
    amountMinor: amounts[index],
  }));
}

export function validateCustomSplit(
  amount: bigint,
  splits: readonly Split[],
): Split[] {
  validateParticipants(splits.map((split) => split.participantId));
  if (amount <= 0n || splits.some((split) => split.amountMinor <= 0n))
    throw new Error("Todas las partes deben ser positivas.");
  if (splits.reduce((sum, split) => sum + split.amountMinor, 0n) !== amount)
    throw new Error("Las partes deben sumar exactamente el total.");
  return splits
    .map((split) => ({ ...split }))
    .sort((a, b) =>
      a.participantId < b.participantId
        ? -1
        : a.participantId > b.participantId
          ? 1
          : 0,
    );
}

/** Whoever paid also takes all of it: there is no split to show. */
export const isIndividual = (expense: {
  payerId: string;
  payers?: readonly unknown[] | null;
  splits: readonly { participantId: string }[];
}) =>
  !expense.payers?.length &&
  expense.splits.length === 1 &&
  expense.splits[0].participantId === expense.payerId;

export type Expense = {
  payerId: string;
  currency: Currency;
  amountMinor: bigint;
  splits: readonly Split[];
  /** What each one put, when several paid. */
  payers?: readonly Split[];
  covers?: readonly Cover[];
};
/** Somebody who pays another person's part: lent, or as an invitation. */
export type Cover = { participantId: string; byId: string; gift: boolean };
/** Whose expense a part is: of whoever invites, or of the person themselves. */
export function bearer(covers: readonly Cover[] | undefined, id: string) {
  return (
    covers?.find((cover) => cover.gift && cover.participantId === id)?.byId ??
    id
  );
}
/** What an expense costs somebody, invitations included. */
export function shareOf(
  expense: {
    splits: readonly { participantId: string; amountMinor: string }[];
    covers?: readonly Cover[];
  },
  id: string | null,
) {
  return expense.splits.reduce(
    (sum, part) =>
      bearer(expense.covers, part.participantId) === id
        ? sum + BigInt(part.amountMinor)
        : sum,
    0n,
  );
}
export function calculateBalances(expenses: readonly Expense[]) {
  const books: Record<Currency, Map<string, bigint>> = {
    PEN: new Map(),
    USD: new Map(),
  };
  for (const expense of expenses) {
    if (!expense.payerId.trim() || !["PEN", "USD"].includes(expense.currency))
      throw new Error("Gasto inválido.");
    validateCustomSplit(expense.amountMinor, expense.splits);
    const book = books[expense.currency];
    if (expense.payers)
      validateCustomSplit(expense.amountMinor, expense.payers);
    for (const paid of expense.payers ?? [
      { participantId: expense.payerId, amountMinor: expense.amountMinor },
    ])
      book.set(
        paid.participantId,
        (book.get(paid.participantId) ?? 0n) + paid.amountMinor,
      );
    // Lending changes who each one owes, not anybody's net amount.
    for (const split of expense.splits) {
      const id = bearer(expense.covers, split.participantId);
      book.set(id, (book.get(id) ?? 0n) - split.amountMinor);
    }
  }
  return books;
}
