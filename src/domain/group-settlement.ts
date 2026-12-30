import type { PaymentContext } from "../server/payment-repository.ts";
import {
  bilateralCards,
  creditDescription,
  expensePlaces,
} from "./bilateral-settlement.ts";
import { calculateBalances, type Currency, type Expense } from "./money.ts";
import {
  consolidatedBalances,
  planSettlement,
  type Transfer,
} from "./settlement.ts";

export type { GroupCredit } from "../server/payment-repository.ts";
export type GroupHistoryEvent =
  import("../server/payment-repository.ts").GroupSettlementEvent;
type GroupContext = PaymentContext;
export type GroupBreakdown = {
  id: string;
  kind: "expense" | "credit" | "adjustment";
  counterpartyId: string | null;
  expenseId: string | null;
  description: string;
  spentOn: string | null;
  amountMinor: bigint;
  eventId: string | null;
};
export type GroupSummaryRow = {
  participantId: string;
  receivableMinor: bigint;
  payableMinor: bigint;
  balanceMinor: bigint;
  receivables: GroupBreakdown[];
  payables: GroupBreakdown[];
};
export type GroupBlockReason =
  "configuration" | "pending" | "reconciliation" | "mismatch";
export type GroupSettlementBook = {
  currency: Currency;
  rows: GroupSummaryRow[];
  transfers: Transfer[];
  minimumProven: boolean;
  blocked: boolean;
  blockReasons: GroupBlockReason[];
  needsConsolidation: boolean;
  eligibleForZeroConsolidation: string[];
  visible: boolean;
  history: GroupHistoryEvent[];
};

function sourceBalances(
  context: PaymentContext,
): Record<Currency, Map<string, bigint>> {
  const expenses: Expense[] = context.expenses.map((expense) => ({
    payerId: expense.payerId,
    payers: expense.payers?.map((one) => ({
      participantId: one.participantId,
      amountMinor: BigInt(one.amountMinor),
    })),
    currency: expense.currency,
    amountMinor: BigInt(expense.amountMinor),
    splits: expense.splits.map((part) => ({
      participantId: part.participantId,
      amountMinor: BigInt(part.amountMinor),
    })),
    covers: expense.covers,
  }));
  const balances =
    context.configuration.mode === "separate"
      ? calculateBalances(expenses)
      : {
          PEN: consolidatedBalances(expenses, {
            numerator: BigInt(context.configuration.rate.numerator),
            denominator: BigInt(context.configuration.rate.denominator),
          }),
          USD: new Map<string, bigint>(),
        };
  for (const id of context.participants)
    for (const currency of ["PEN", "USD"] as const) {
      if (!balances[currency].has(id)) balances[currency].set(id, 0n);
    }
  for (const payment of context.payments) {
    if (payment.state !== "confirmed") continue;
    const book = balances[payment.currency];
    const amount = BigInt(payment.amountMinor);
    book.set(payment.senderId, (book.get(payment.senderId) ?? 0n) + amount);
    book.set(payment.receiverId, (book.get(payment.receiverId) ?? 0n) - amount);
  }
  // Settlements made across spaces also reduce what is owed in this one.
  for (const movement of context.crossSpaceMovements ?? []) {
    const book = balances[movement.currency];
    const amount = BigInt(movement.amountMinor);
    book.set(movement.senderId, (book.get(movement.senderId) ?? 0n) + amount);
    book.set(
      movement.receiverId,
      (book.get(movement.receiverId) ?? 0n) - amount,
    );
  }
  return balances;
}

/** Current pending claims, not historical gross spending; amounts stay in minor units. */
export function groupSettlementBooks(
  context: GroupContext,
): Record<Currency, GroupSettlementBook> {
  const expected = sourceBalances(context);
  const makeBook = (currency: Currency): GroupSettlementBook => ({
    currency,
    rows: context.participants.map((participantId) => ({
      participantId,
      receivableMinor: 0n,
      payableMinor: 0n,
      balanceMinor: 0n,
      receivables: [],
      payables: [],
    })),
    transfers: [],
    minimumProven: true,
    blocked: false,
    blockReasons: [],
    needsConsolidation: false,
    eligibleForZeroConsolidation: [],
    visible: false,
    history: [...(context.groupEvents ?? [])]
      .filter((event) => event.currency === currency)
      .sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
      ),
  });
  const books: Record<Currency, GroupSettlementBook> = {
    PEN: makeBook("PEN"),
    USD: makeBook("USD"),
  };
  const add = (
    currency: Currency,
    senderId: string,
    receiverId: string,
    amount: bigint,
    item: Omit<GroupBreakdown, "amountMinor" | "counterpartyId">,
  ) => {
    if (amount <= 0n || senderId === receiverId) return;
    const sender = books[currency].rows.find(
      (row) => row.participantId === senderId,
    );
    const receiver = books[currency].rows.find(
      (row) => row.participantId === receiverId,
    );
    if (!sender || !receiver)
      throw new Error("Participante no válido en los saldos del grupo.");
    sender.payableMinor += amount;
    sender.payables.push({
      ...item,
      counterpartyId: receiverId,
      amountMinor: amount,
    });
    receiver.receivableMinor += amount;
    receiver.receivables.push({
      ...item,
      counterpartyId: senderId,
      amountMinor: amount,
    });
  };
  if (context.positions !== undefined) {
    for (const part of context.positions)
      add(
        part.currency,
        part.senderId,
        part.receiverId,
        BigInt(part.remainingMinor),
        {
          id: `expense:${part.expenseId}:${part.senderId}:${part.receiverId}`,
          kind: "expense",
          expenseId: part.expenseId,
          description: part.description,
          spentOn: part.spentOn,
          eventId: null,
        },
      );
  } else {
    // Compatibility with older snapshots; each expense edge is counted only at its debtor.
    for (const participantId of context.participants)
      for (const card of bilateralCards(context, participantId)) {
        for (const row of card.rows)
          if (row.kind === "expense" && row.remainingMinor < 0n)
            add(
              row.currency,
              participantId,
              card.counterpartyId,
              -row.remainingMinor,
              {
                id: row.id,
                kind: "expense",
                expenseId: row.expenseId,
                description: row.description,
                spentOn: row.spentOn,
                eventId: row.eventId,
              },
            );
      }
  }
  for (const [index, credit] of (context.groupCredits ?? []).entries())
    add(
      credit.currency,
      credit.senderId,
      credit.receiverId,
      BigInt(credit.amountMinor),
      {
        id: `credit:${credit.eventId}:${index}`,
        kind: "credit",
        expenseId: null,
        description: creditDescription(context, credit.eventId),
        spentOn:
          context.groupEvents?.find((event) => event.id === credit.eventId)
            ?.paidOn ?? null,
        eventId: credit.eventId,
      },
    );
  for (const currency of ["PEN", "USD"] as const) {
    const book = books[currency];
    if (!context.configurationChosenBy) book.blockReasons.push("configuration");
    if (
      context.payments.some(
        (payment) =>
          payment.currency === currency && payment.state === "pending",
      )
    )
      book.blockReasons.push("pending");
    if (
      context.reconciliationRequired?.some((item) => item.currency === currency)
    )
      book.blockReasons.push("reconciliation");
    for (const row of book.rows) {
      const balance = expected[currency].get(row.participantId) ?? 0n;
      const difference = balance - (row.receivableMinor - row.payableMinor);
      // Unattributed legacy cash must remain visible. Pending payments never become cash.
      if (difference !== 0n) {
        const amount = difference < 0n ? -difference : difference;
        const adjustment: GroupBreakdown = {
          id: `adjustment:${currency}:${row.participantId}`,
          kind: "adjustment",
          counterpartyId: null,
          expenseId: null,
          description: "Pagos por revisar",
          spentOn: null,
          amountMinor: amount,
          eventId: null,
        };
        if (difference > 0n) {
          row.receivableMinor += amount;
          row.receivables.push(adjustment);
        } else {
          row.payableMinor += amount;
          row.payables.push(adjustment);
        }
        if (!book.blockReasons.includes("mismatch"))
          book.blockReasons.push("mismatch");
      }
      row.balanceMinor = row.receivableMinor - row.payableMinor;
      const place = expensePlaces(context);
      const compare = (a: GroupBreakdown, b: GroupBreakdown) =>
        (a.counterpartyId ?? "").localeCompare(b.counterpartyId ?? "") ||
        (b.spentOn ?? "").localeCompare(a.spentOn ?? "") ||
        place(b.expenseId) - place(a.expenseId) ||
        a.id.localeCompare(b.id);
      row.receivables.sort(compare);
      row.payables.sort(compare);
    }
    const plan = planSettlement(
      new Map(book.rows.map((row) => [row.participantId, row.balanceMinor])),
      currency,
    );
    book.transfers = plan.transfers;
    book.minimumProven = plan.minimumProven;
    book.blocked = book.blockReasons.length > 0;
    book.eligibleForZeroConsolidation = [
      ...new Set(
        (context.groupCycles ?? [])
          .filter((cycle) => cycle.currency === currency)
          .flatMap((cycle) => cycle.participantIds),
      ),
    ];
    const hasClaims = book.rows.some(
      (row) => row.receivableMinor > 0n || row.payableMinor > 0n,
    );
    book.needsConsolidation = book.transfers.length === 0 && hasClaims;
    book.visible =
      hasClaims ||
      book.history.length > 0 ||
      book.blockReasons.some(
        (reason) => reason === "pending" || reason === "reconciliation",
      );
  }
  return books;
}
