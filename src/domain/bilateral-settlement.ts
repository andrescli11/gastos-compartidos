import type { Currency } from "./money.ts";
import { convertExpense } from "./settlement.ts";
import type {
  PaymentContext,
  PaymentPosition,
} from "../server/payment-repository.ts";
export type BilateralHistory = {
  id: string;
  source: "bilateral" | "legacy";
  kind: "net" | "expense" | "legacy";
  paymentId: string | null;
  state: "pending" | "confirmed" | "rejected" | "voided";
  version: number;
  participantId: string;
  counterpartyId: string;
  currency: Currency;
  senderId: string | null;
  receiverId: string | null;
  amountMinor: bigint;
  offsetMinor: bigint;
  paidOn: string | null;
  createdAt: string | null;
  allocations: {
    expenseId: string;
    senderId: string;
    receiverId: string;
    amountMinor: bigint;
  }[];
};
export type BilateralRow = {
  id: string;
  kind: "expense" | "reconciliation" | "group-credit";
  expenseId: string | null;
  description: string;
  spentOn: string | null;
  currency: Currency;
  /** Positive means this participant is owed; negative means they owe the peer. */
  amountMinor: bigint;
  remainingMinor: bigint;
  state: "pending" | "paid";
  rejected: boolean;
  eventId: string | null;
  groupEventId: string | null;
  paymentId: string | null;
  paidOn: string | null;
};
export type BilateralCard = {
  counterpartyId: string;
  rows: BilateralRow[];
  history: BilateralHistory[];
  totals: Record<Currency, bigint>;
  reconciliation: Record<Currency, bigint>;
  reconciliationRequired: Record<Currency, boolean>;
};
/** Explains where a balance without its own expense comes from. */
export function creditDescription(
  context: PaymentContext,
  eventId: string,
): string {
  if (context.groupEvents?.some((event) => event.id === eventId))
    return "Crédito por pago consolidado";
  const payment = context.payments.find((payment) => payment.id === eventId);
  return payment && !payment.expenseAllocations?.length
    ? "Saldo a favor por un pago anterior"
    : "Corrección de un gasto ya liquidado";
}
/** Historical dates must never silently become today's date. */
export function bilateralPaymentDate(
  paidOn?: string,
  createdAt?: string,
): string | null {
  if (
    paidOn &&
    /^\d{4}-\d{2}-\d{2}$/.test(paidOn) &&
    Number.isFinite(Date.parse(paidOn + "T00:00:00Z")) &&
    new Date(paidOn + "T00:00:00Z").toISOString().slice(0, 10) === paidOn
  )
    return paidOn;
  if (!createdAt || !Number.isFinite(Date.parse(createdAt))) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(createdAt));
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
function history(context: PaymentContext): BilateralHistory[] {
  const result: BilateralHistory[] = (context.bilateralEvents ?? []).map(
    (e) => ({
      ...e,
      source: "bilateral",
      amountMinor: BigInt(e.amountMinor),
      offsetMinor: BigInt(e.offsetMinor),
      allocations: e.allocations.map((a) => ({
        ...a,
        amountMinor: BigInt(a.amountMinor),
      })),
    }),
  );
  const linked = new Set(
    (context.bilateralEvents ?? []).flatMap((e) =>
      e.paymentId ? [e.paymentId] : [],
    ),
  );
  for (const p of context.payments) {
    if (
      p.groupEventId ||
      linked.has(p.id) ||
      (p.bilateralEventId && result.some((e) => e.id === p.bilateralEventId))
    )
      continue;
    result.push({
      id: p.id,
      source: "legacy",
      kind: p.expenseAllocations?.length === 1 ? "expense" : "legacy",
      paymentId: p.id,
      state: p.state,
      version: p.version,
      participantId: p.senderId,
      counterpartyId: p.receiverId,
      currency: p.currency,
      senderId: p.senderId,
      receiverId: p.receiverId,
      amountMinor: BigInt(p.amountMinor),
      offsetMinor: 0n,
      paidOn: bilateralPaymentDate(p.paidOn, p.createdAt),
      createdAt: p.createdAt ?? null,
      allocations: (p.expenseAllocations ?? []).map((a) => ({
        ...a,
        senderId: p.senderId,
        receiverId: p.receiverId,
        amountMinor: BigInt(a.amountMinor),
      })),
    });
  }
  return result.sort(
    (a, b) =>
      (b.createdAt ?? b.paidOn ?? "").localeCompare(
        a.createdAt ?? a.paidOn ?? "",
      ) || a.id.localeCompare(b.id),
  );
}
/** The server sends the positions from the earliest expense to the latest. */
export function expensePlaces(context: Pick<PaymentContext, "positions">) {
  const places = new Map(
    (context.positions ?? []).map((part, index) => [part.expenseId, index]),
  );
  return (expenseId: string | null | undefined) =>
    expenseId ? (places.get(expenseId) ?? -1) : -1;
}
function positions(
  context: PaymentContext,
  events: BilateralHistory[],
): PaymentPosition[] {
  if (context.positions !== undefined) return context.positions;
  const output: PaymentPosition[] = [];
  for (const raw of context.expenses) {
    const original = {
      payerId: raw.payerId,
      currency: raw.currency,
      amountMinor: BigInt(raw.amountMinor),
      splits: raw.splits.map((s) => ({
        ...s,
        amountMinor: BigInt(s.amountMinor),
      })),
    };
    const expense =
      context.configuration.mode === "separate"
        ? original
        : convertExpense(original, {
            numerator: BigInt(context.configuration.rate.numerator),
            denominator: BigInt(context.configuration.rate.denominator),
          });
    if (!expense) continue;
    for (const split of expense.splits) {
      if (split.participantId === expense.payerId) continue;
      const closed = events
        .filter(
          (e) => e.state === "confirmed" && e.currency === expense.currency,
        )
        .flatMap((e) => e.allocations)
        .filter(
          (a) =>
            a.expenseId === raw.id &&
            a.senderId === split.participantId &&
            a.receiverId === expense.payerId,
        )
        .reduce((sum, a) => sum + a.amountMinor, 0n);
      output.push({
        expenseId: raw.id,
        senderId: split.participantId,
        receiverId: expense.payerId,
        currency: expense.currency,
        amountMinor: split.amountMinor.toString(),
        confirmedMinor: closed.toString(),
        pendingMinor: "0",
        remainingMinor: (split.amountMinor > closed
          ? split.amountMinor - closed
          : 0n
        ).toString(),
        description: raw.description,
        spentOn: raw.spentOn,
      });
    }
  }
  return output;
}
/** One card per peer. Cash payments and offsets remain distinct audit concepts. */
export function bilateralCards(
  context: PaymentContext,
  participantId: string,
): BilateralCard[] {
  if (!context.participants.includes(participantId))
    throw new Error("Participante no válido.");
  const events = history(context),
    parts = positions(context, events),
    place = expensePlaces(context);
  const reconciliation =
    context.reconciliationRequired ??
    context.payments.flatMap((p) => {
      if (p.state !== "confirmed" || p.groupEventId) return [];
      const allocated = (p.expenseAllocations ?? []).reduce(
        (sum, a) => sum + BigInt(a.amountMinor),
        0n,
      );
      const remaining = BigInt(p.amountMinor) - allocated;
      return remaining > 0n
        ? [
            {
              senderId: p.senderId,
              receiverId: p.receiverId,
              currency: p.currency,
              amountMinor: remaining.toString(),
            },
          ]
        : [];
    });
  return context.participants
    .filter((id) => id !== participantId)
    .map((counterpartyId) => {
      const pair = (sender: string | null, receiver: string | null) =>
        (sender === participantId && receiver === counterpartyId) ||
        (sender === counterpartyId && receiver === participantId);
      const card: BilateralCard = {
        counterpartyId,
        rows: [],
        history: events.filter((e) => pair(e.participantId, e.counterpartyId)),
        totals: { PEN: 0n, USD: 0n },
        reconciliation: { PEN: 0n, USD: 0n },
        reconciliationRequired: { PEN: false, USD: false },
      };
      for (const p of parts.filter((p) => pair(p.senderId, p.receiverId))) {
        const sign = p.receiverId === participantId ? 1n : -1n;
        const remaining = BigInt(p.remainingMinor) * sign;
        const related = card.history.filter(
          (e) =>
            e.currency === p.currency &&
            e.allocations.some(
              (a) =>
                a.expenseId === p.expenseId &&
                a.senderId === p.senderId &&
                a.receiverId === p.receiverId,
            ),
        );
        const latest = related[0] ?? null;
        const paid = remaining === 0n;
        const confirming = paid
          ? (related.find((e) => e.state === "confirmed") ?? null)
          : null;
        const currentVersion = context.expenses.find(
          (e) => e.id === p.expenseId,
        )?.version;
        const groupRelated = [...(context.groupEvents ?? [])]
          .reverse()
          .filter(
            (event) =>
              event.currency === p.currency &&
              event.sources.some(
                (source) =>
                  source.expenseId === p.expenseId &&
                  source.version === currentVersion,
              ) &&
              event.allocations.some(
                (allocation) =>
                  allocation.expenseId === p.expenseId &&
                  allocation.senderId === p.senderId &&
                  allocation.receiverId === p.receiverId,
              ),
          );
        const applicationIds = new Set(
          (context.groupApplications ?? [])
            .filter(
              (application) =>
                application.expenseId === p.expenseId &&
                application.senderId === p.senderId &&
                application.receiverId === p.receiverId &&
                application.currency === p.currency,
            )
            .map((application) => application.eventId),
        );
        const currentGroup = paid
          ? [...(context.groupEvents ?? [])]
              .reverse()
              .find((event) => applicationIds.has(event.id))
          : undefined;
        const latestGroup = currentGroup ?? groupRelated[0];
        card.rows.push({
          id: `expense:${p.expenseId}:${p.senderId}`,
          kind: "expense",
          expenseId: p.expenseId,
          description: p.description,
          spentOn: p.spentOn,
          currency: p.currency,
          amountMinor: BigInt(p.amountMinor) * sign,
          remainingMinor: remaining,
          state: paid ? "paid" : "pending",
          rejected:
            !paid &&
            (latestGroup
              ? latestGroup.state === "rejected"
              : latest?.state === "rejected"),
          eventId: (confirming ?? latest)?.id ?? null,
          groupEventId: latestGroup?.id ?? null,
          paymentId: (confirming ?? latest)?.paymentId ?? null,
          paidOn: currentGroup?.paidOn ?? confirming?.paidOn ?? null,
        });
        card.totals[p.currency] += remaining;
      }
      for (const credit of (context.groupCredits ?? []).filter((credit) =>
        pair(credit.senderId, credit.receiverId),
      )) {
        const amount =
          BigInt(credit.amountMinor) *
          (credit.receiverId === participantId ? 1n : -1n);
        const event = context.groupEvents?.find(
          (event) => event.id === credit.eventId,
        );
        card.rows.push({
          id: `group-credit:${credit.eventId}:${credit.senderId}`,
          kind: "group-credit",
          expenseId: null,
          description: creditDescription(context, credit.eventId),
          spentOn: null,
          currency: credit.currency,
          amountMinor: amount,
          remainingMinor: amount,
          state: "pending",
          rejected: false,
          eventId: null,
          groupEventId: event?.id ?? null,
          paymentId: event?.paymentId ?? null,
          paidOn: event?.paidOn ?? null,
        });
        card.totals[credit.currency] += amount;
      }
      for (const [index, p] of reconciliation
        .filter((p) => pair(p.senderId, p.receiverId))
        .entries()) {
        const amount =
          BigInt(p.amountMinor) * (p.senderId === participantId ? 1n : -1n);
        card.reconciliation[p.currency] += amount;
        card.reconciliationRequired[p.currency] = true;
        card.totals[p.currency] += amount;
        card.rows.push({
          id: `reconciliation:${counterpartyId}:${p.currency}:${index}`,
          kind: "reconciliation",
          expenseId: null,
          description: "Pago por conciliar",
          spentOn: null,
          currency: p.currency,
          amountMinor: amount,
          remainingMinor: amount,
          state: "pending",
          rejected: false,
          eventId: null,
          groupEventId: null,
          paymentId: null,
          paidOn: null,
        });
      }
      card.rows.sort(
        (a, b) =>
          (b.spentOn ?? "").localeCompare(a.spentOn ?? "") ||
          place(b.expenseId) - place(a.expenseId) ||
          a.id.localeCompare(b.id),
      );
      return card;
    });
}
