import type { PaymentContext } from "../server/payment-repository.ts";
import {
  bilateralPaymentDate,
  expensePlaces,
  type BilateralCard,
} from "./bilateral-settlement.ts";
import { formatMoney, type Currency } from "./money.ts";

/** Amounts travel as text: these rows are also an answer of the server. */
export type PaymentMovement = {
  kind: "payment";
  key: string;
  source: "event" | "legacy" | "group" | "home";
  id: string;
  /** Who sent and received it; without them only debts were offset. */
  senderId: string | null;
  receiverId: string | null;
  /** Between whom, also when no money moved. */
  people: string[];
  amountMinor: string;
  currency: Currency;
  state: "confirmed" | "pending" | "rejected" | "voided";
  date: string | null;
  createdAt: string | null;
  /** The parts it settled, each from who owed it to who was owed. */
  covers: {
    description: string;
    spentOn: string | null;
    senderId: string;
    receiverId: string;
    amountMinor: string;
    remainingMinor: string;
  }[];
};
export type ExpenseMovement = {
  kind: "expense";
  key: string;
  expenseId: string;
  description: string;
  date: string | null;
  createdAt: string | null;
  currency: Currency;
  /** Positive when the person is owed it. */
  amountMinor: string;
  remainingMinor: string;
  /** Whose parts it includes besides their own. */
  partOf?: string[];
  /** Whom the creditor pays it, when it was not them. */
  paidToId?: string;
};
export type Adjustment = {
  kind: "adjustment";
  key: string;
  description: string;
  date: null;
  createdAt: null;
  currency: Currency;
  amountMinor: string;
};
/** A line of the account with one person; the sum of all is the balance. */
export type StatementRow = (PaymentMovement | ExpenseMovement | Adjustment) & {
  /** What it adds to or takes from the balance; "0" when it does not count. */
  effectMinor: string;
};

const abs = (value: bigint) => (value < 0n ? -value : value);
const sum = (values: (string | bigint)[]) =>
  values.reduce<bigint>((total, value) => total + BigInt(value), 0n);
const stands = (payment: PaymentMovement) => payment.state === "confirmed";

/** Every payment of a space, whichever way it was recorded. */
export function spacePayments(context: PaymentContext): PaymentMovement[] {
  const list: PaymentMovement[] = [];
  const positions = context.positions ?? [];
  const expenses = new Map(context.expenses.map((one) => [one.id, one]));
  const covered = (
    parts: {
      expenseId: string;
      senderId: string;
      receiverId: string;
      amountMinor: string;
    }[],
  ): PaymentMovement["covers"] =>
    parts.map(({ expenseId, senderId, receiverId, amountMinor }) => {
      const position = positions.find(
        (one) =>
          one.expenseId === expenseId &&
          one.senderId === senderId &&
          one.receiverId === receiverId,
      );
      const expense = position ?? expenses.get(expenseId);
      return {
        description: expense?.description ?? "Gasto anterior",
        spentOn: expense?.spentOn ?? null,
        senderId,
        receiverId,
        amountMinor,
        remainingMinor: position?.remainingMinor ?? "0",
      };
    });
  const linked = new Set<string | null>();
  for (const event of context.bilateralEvents ?? []) {
    linked.add(event.paymentId);
    list.push({
      kind: "payment",
      key: `event:${event.id}`,
      source: "event",
      id: event.id,
      senderId: event.senderId,
      receiverId: event.receiverId,
      people: [event.participantId, event.counterpartyId],
      amountMinor: event.amountMinor,
      currency: event.currency,
      state: event.state,
      date: bilateralPaymentDate(event.paidOn, event.createdAt),
      createdAt: event.createdAt,
      covers: covered(event.allocations),
    });
  }
  for (const payment of context.payments) {
    if (payment.groupEventId || linked.has(payment.id)) continue;
    const { senderId, receiverId } = payment;
    list.push({
      kind: "payment",
      key: `legacy:${payment.id}`,
      source: "legacy",
      id: payment.id,
      senderId,
      receiverId,
      people: [senderId, receiverId],
      amountMinor: payment.amountMinor,
      currency: payment.currency,
      state: payment.state,
      date: bilateralPaymentDate(payment.paidOn, payment.createdAt),
      createdAt: payment.createdAt ?? null,
      covers: covered(
        (payment.expenseAllocations ?? []).map((part) => ({
          ...part,
          senderId,
          receiverId,
        })),
      ),
    });
  }
  for (const event of context.groupEvents ?? []) {
    const { senderId, receiverId } = event;
    list.push({
      kind: "payment",
      key: `group:${event.id}`,
      source: "group",
      id: event.id,
      senderId,
      receiverId,
      people:
        senderId && receiverId
          ? [senderId, receiverId]
          : event.involvedParticipants,
      amountMinor: event.amountMinor,
      currency: event.currency,
      state: event.state,
      date: bilateralPaymentDate(event.paidOn, event.createdAt),
      createdAt: event.createdAt,
      covers: covered(event.allocations),
    });
  }
  // The home settles both directions of a space at once: here it is their net.
  const home = new Map<
    string,
    NonNullable<PaymentContext["crossSpaceMovements"]>
  >();
  for (const leg of context.crossSpaceMovements ?? []) {
    const pair = [leg.senderId, leg.receiverId].sort().join(":");
    const key = `home:${leg.receiptId}:${pair}:${leg.currency}`;
    home.set(key, [...(home.get(key) ?? []), leg]);
  }
  for (const [key, legs] of home) {
    const [first] = legs;
    const net = sum(
      legs.map((leg) =>
        leg.receiverId === first.receiverId
          ? leg.amountMinor
          : -BigInt(leg.amountMinor),
      ),
    );
    const [senderId, receiverId] =
      net < 0n
        ? [first.receiverId, first.senderId]
        : [first.senderId, first.receiverId];
    list.push({
      kind: "payment",
      key,
      source: "home",
      id: first.receiptId,
      senderId: net === 0n ? null : senderId,
      receiverId: net === 0n ? null : receiverId,
      people: [first.senderId, first.receiverId],
      amountMinor: abs(net).toString(),
      currency: first.currency,
      state: "confirmed",
      date: first.appliedOn,
      createdAt: first.createdAt ?? null,
      covers: [],
    });
  }
  return list;
}

type Dated = { date: string | null; createdAt: string | null };
const entered = (row: Dated) => Date.parse(row.createdAt ?? "") || 0;
/** By date and then by when it was entered in the app; what has no date goes last. */
export const latestFirst = (a: Dated, b: Dated) =>
  (b.date ?? "").localeCompare(a.date ?? "") || entered(b) - entered(a);

/** Puts the payments among expenses that already come in that order. */
export function merge<T extends Dated>(
  expenses: T[],
  payments: PaymentMovement[],
): (T | PaymentMovement)[] {
  const waiting = [...payments].sort(latestFirst);
  const list: (T | PaymentMovement)[] = [];
  for (const expense of expenses) {
    while (
      waiting.length &&
      ((waiting[0].date ?? "") > (expense.date ?? "") ||
        // One just saved may not say when yet: it is the latest.
        (waiting[0].date === expense.date &&
          !!expense.createdAt &&
          entered(waiting[0]) > entered(expense)))
    )
      list.push(waiting.shift()!);
    list.push(expense);
  }
  return [...list, ...waiting];
}

/**
 * The account of one person with another: every shared part and every payment,
 * from the latest. Whatever they do not explain (netting with more people, an
 * earlier payment without its expense) is one line more, so it always adds up.
 */
export function statement(
  context: PaymentContext,
  person: string,
  card: Pick<BilateralCard, "counterpartyId" | "rows" | "totals">,
  payments = spacePayments(context),
): StatementRow[] {
  const place = expensePlaces(context);
  const created = new Map(
    context.expenses.map((one) => [one.id, one.createdAt ?? null]),
  );
  const parts = card.rows
    .filter((row) => row.kind === "expense")
    .map((row): StatementRow & ExpenseMovement => {
      const position = context.positions?.find(
        (one) =>
          one.expenseId === row.expenseId &&
          [one.senderId, one.receiverId].includes(person) &&
          [one.senderId, one.receiverId].includes(card.counterpartyId),
      );
      return {
        kind: "expense",
        key: `${row.id}:${row.currency}`,
        expenseId: row.expenseId!,
        description: row.description,
        date: row.spentOn,
        createdAt: created.get(row.expenseId!) ?? null,
        currency: row.currency,
        amountMinor: row.amountMinor.toString(),
        remainingMinor: abs(row.remainingMinor).toString(),
        effectMinor: row.amountMinor.toString(),
        ...(position?.covers
          ? { partOf: position.covers.map((cover) => cover.participantId) }
          : {}),
        ...(position?.paidToId ? { paidToId: position.paidToId } : {}),
      };
    })
    .sort(
      (a, b) =>
        latestFirst(a, b) ||
        place(b.expenseId) - place(a.expenseId) ||
        a.key.localeCompare(b.key),
    );
  const paid = payments
    .filter(
      ({ people }) =>
        people.includes(person) && people.includes(card.counterpartyId),
    )
    .map((payment): StatementRow & PaymentMovement => ({
      ...payment,
      effectMinor: !stands(payment)
        ? "0"
        : payment.receiverId === person
          ? (-BigInt(payment.amountMinor)).toString()
          : payment.senderId === person
            ? payment.amountMinor
            : "0",
    }));
  const rows = merge(parts, paid) as StatementRow[];
  for (const currency of ["PEN", "USD"] as const) {
    const left =
      card.totals[currency] -
      sum(
        rows
          .filter((row) => row.currency === currency)
          .map((row) => row.effectMinor),
      );
    if (left === 0n) continue;
    rows.push({
      kind: "adjustment",
      key: `adjustment:${currency}`,
      description: context.groupEvents?.some(
        (event) => event.state === "confirmed" && event.currency === currency,
      )
        ? "Descontado con otras personas del espacio"
        : "Ajuste por pagos anteriores",
      date: null,
      createdAt: null,
      currency,
      amountMinor: left.toString(),
      effectMinor: left.toString(),
    });
  }
  return rows;
}

/** What some lines add up to, in each currency they have. */
export function subtotal(rows: StatementRow[]) {
  return (["PEN", "USD"] as const)
    .map((currency) => ({
      currency,
      amountMinor: sum(
        rows
          .filter((row) => row.currency === currency)
          .map((row) => row.effectMinor),
      ),
    }))
    .filter(({ currency }) => rows.some((row) => row.currency === currency));
}

export const signedAmount = (value: string | bigint, currency: Currency) => {
  const amount = BigInt(value);
  return `${amount > 0n ? "+ " : amount < 0n ? "− " : ""}${formatMoney(abs(amount), currency)}`;
};

type Name = (id: string) => string;
/** «Beto te pagó», seen by one person. */
export function paymentTitle(
  { senderId, receiverId, people }: PaymentMovement,
  /** Who is reading: in the home, one in each space. */
  me: readonly (string | null)[],
  name: Name,
) {
  if (senderId && receiverId)
    return me.includes(receiverId)
      ? `${name(senderId)} te pagó`
      : me.includes(senderId)
        ? `Pagaste a ${name(receiverId)}`
        : `${name(senderId)} pagó a ${name(receiverId)}`;
  if (people.length !== 2) return "Saldos consolidados";
  const others = people.filter((id) => !me.includes(id));
  return others.length < people.length
    ? `Deudas descontadas con ${others.map(name).join(" y ")}`
    : `Deudas descontadas entre ${others.map(name).join(" y ")}`;
}
export function paymentNotes(payment: PaymentMovement) {
  return [
    payment.source === "home" ? "Desde Inicio" : "",
    !payment.senderId && payment.source !== "home" ? "Sin transferencia" : "",
    { confirmed: "", pending: "Por revisar", voided: "Anulado", rejected: "" }[
      payment.state
    ],
    payment.state === "rejected"
      ? payment.senderId
        ? "No recibido"
        : "Revertido"
      : "",
  ].filter(Boolean);
}
/** Whether somebody may say it was not received; the server decides again. */
export function deniable(
  payment: PaymentMovement,
  actsFor: (id: string) => boolean,
) {
  if (payment.state !== "confirmed" || payment.source === "home") return false;
  return payment.receiverId
    ? actsFor(payment.receiverId)
    : payment.people.some(actsFor);
}
