import { equalSplit, formatMoney, parseMoney, type Currency } from "./money.ts";

/** What one person put towards an expense. */
export type Paid = { participantId: string; amountMinor: string };
/**
 * `payers` only exists when several people paid. `payerId` is then the one of
 * them who manages the expense (ADR051).
 */
export type WithPayers = {
  payerId: string;
  amountMinor: string;
  payers?: Paid[] | null;
};
export const PAYER_LIMIT = 200;

export const paidBy = (expense: WithPayers): Paid[] =>
  expense.payers?.length
    ? expense.payers
    : [{ participantId: expense.payerId, amountMinor: expense.amountMinor }];
export const isPayer = (
  expense: Omit<WithPayers, "amountMinor">,
  id: string,
) =>
  expense.payers?.length
    ? expense.payers.some((one) => one.participantId === id)
    : expense.payerId === id;
const minor = (text: string) => (/^\d{1,14}$/.test(text) ? BigInt(text) : 0n);

/** Whoever put the most: the cents left over in a split are theirs. */
export function mainPayer(
  expense: Pick<WithPayers, "payerId" | "payers">,
): string {
  let most = expense.payerId;
  const put = (id: string) =>
    minor(
      expense.payers?.find((one) => one.participantId === id)?.amountMinor ??
        "",
    );
  for (const { participantId: id } of expense.payers ?? [])
    if (
      put(id) > put(most) ||
      (put(id) === put(most) && most !== expense.payerId && id < most)
    )
      most = id;
  return most;
}

/** Completes amounts: whoever has none shares equally what is left. */
export function fillPaid(
  total: string,
  parts: { id: string; amount: string | null }[],
): Paid[] {
  try {
    const known = parts.map((part) =>
      part.amount === null ? null : parseMoney(part.amount),
    );
    const open = parts.filter((_, index) => known[index] === null);
    const rest =
      parseMoney(total) -
      known.reduce<bigint>((sum, amount) => sum + (amount ?? 0n), 0n);
    const shares = open.length
      ? equalSplit(
          rest,
          open.map((part) => part.id),
          open[0].id,
        )
      : [];
    return parts.map(({ id }, index) => ({
      participantId: id,
      amountMinor: (
        known[index] ??
        shares.find((share) => share.participantId === id)!.amountMinor
      ).toString(),
    }));
  } catch {
    return parts.map(({ id }) => ({ participantId: id, amountMinor: "" }));
  }
}

/** Why several payers cannot be saved; empty when they can. */
export function payersProblem(
  payers: Paid[] | null | undefined,
  total: string,
  currency: Currency | "",
  canAct?: (id: string) => boolean,
): string {
  if (!payers) return "";
  if (payers.length < 2)
    return "Marca al menos a dos personas, o elige «Pagó una sola persona».";
  if (payers.some((one) => minor(one.amountMinor) <= 0n))
    return "Escribe cuánto puso cada uno.";
  const money = (value: bigint) =>
    currency
      ? formatMoney(value, currency)
      : formatMoney(value, "PEN").slice(3);
  const left =
    minor(total) -
    payers.reduce((sum, one) => sum + minor(one.amountMinor), 0n);
  if (left)
    return `${left > 0n ? "Faltan" : "Sobran"} ${money(left < 0n ? -left : left)}. Lo que puso cada uno debe sumar ${money(minor(total))}.`;
  if (canAct && !payers.some((one) => canAct(one.participantId)))
    return "Si tú no pusiste dinero, debe registrarlo alguien que sí pagó.";
  return "";
}

/** Who manages the expense: whoever did already, if they are still among them. */
export const manager = (
  payers: Paid[],
  current: string,
  me: string | null,
  canAct: (id: string) => boolean,
) => {
  const ids = payers.map((one) => one.participantId);
  return (
    [current, me ?? ""].find((id) => ids.includes(id) && canAct(id)) ??
    ids.find(canAct) ??
    current
  );
};

const listed = (names: string[]) =>
  new Intl.ListFormat("es", { type: "conjunction" }).format(names);
/** «pagaste tú», «pagó Ana», «pagaron tú y Bruno». */
export function whoPaid(
  expense: Pick<WithPayers, "payerId" | "payers">,
  name: (id: string) => string,
  me?: string | null,
) {
  if (!expense.payers?.length)
    return expense.payerId === me
      ? "pagaste tú"
      : `pagó ${name(expense.payerId)}`;
  const ids = expense.payers.map((one) => one.participantId);
  const others = ids
    .filter((id) => id !== me)
    .map(name)
    .sort((one, other) => one.localeCompare(other, "es", { numeric: true }));
  return `pagaron ${listed([...(ids.length > others.length ? ["tú"] : []), ...others])}`;
}
export const payerNames = (
  expense: Pick<WithPayers, "payerId" | "payers">,
  name: (id: string) => string,
) =>
  listed(
    expense.payers?.length
      ? expense.payers.map((one) => name(one.participantId))
      : [name(expense.payerId)],
  );

export type Debt = { from: string; to: string; amountMinor: bigint };
/**
 * Who owes whom, from what each one put minus their share. The same rule as
 * app_private.match_debts: equal amounts first, then the largest ones.
 */
export function debtsOf(
  expense: WithPayers & { splits: readonly Paid[] },
): Debt[] {
  const net = new Map<string, bigint>();
  const add = (id: string, amount: bigint) =>
    net.set(id, (net.get(id) ?? 0n) + amount);
  for (const one of paidBy(expense))
    add(one.participantId, minor(one.amountMinor));
  for (const one of expense.splits)
    add(one.participantId, -minor(one.amountMinor));
  const list: Debt[] = [];
  const order = (one: bigint, other: bigint) =>
    one < other ? -1 : one > other ? 1 : 0;
  const text = (one: string, other: string) =>
    one < other ? -1 : one > other ? 1 : 0;
  for (;;) {
    const [best] = [...net]
      .filter(([, amount]) => amount < 0n)
      .flatMap(([from, debt]) =>
        [...net]
          .filter(([, amount]) => amount > 0n)
          .map(([to, credit]) => ({ from, to, debt, credit })),
      )
      .sort(
        (a, b) =>
          Number(a.debt + a.credit !== 0n) - Number(b.debt + b.credit !== 0n) ||
          order(a.debt, b.debt) ||
          order(b.credit, a.credit) ||
          text(a.from, b.from) ||
          text(a.to, b.to),
      );
    if (!best) return list;
    const amount = -best.debt < best.credit ? -best.debt : best.credit;
    net.set(best.from, best.debt + amount);
    net.set(best.to, best.credit - amount);
    list.push({ from: best.from, to: best.to, amountMinor: amount });
  }
}
