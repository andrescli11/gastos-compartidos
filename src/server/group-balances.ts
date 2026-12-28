import {
  groupSettlementBooks,
  type GroupSettlementBook,
} from "../domain/group-settlement.ts";
import type { Currency } from "../domain/money.ts";
import type { PaymentContext } from "./payment-repository.ts";

type Row = {
  id: string;
  name: string;
  PEN: string;
  USD: string;
  spaceCount: number;
  spaceName: string;
  apart: string;
  consolidated: true;
};
/**
 * What the reader still pays or receives in a netted space: the same transfers
 * its «Consolidado» view proposes, so both always agree.
 */
export function groupBalances(
  space: { id: string; name: string },
  context: PaymentContext,
  names: ReadonlyMap<string, string>,
): Row[] {
  const me = context.actor.participantId;
  if (!me) return [];
  const books: Record<Currency, GroupSettlementBook> =
    groupSettlementBooks(context);
  const totals = new Map<string, Record<Currency, bigint>>();
  for (const currency of ["PEN", "USD"] as const)
    for (const transfer of books[currency].transfers) {
      const receives = transfer.receiverId === me;
      if (!receives && transfer.senderId !== me) continue;
      const other = receives ? transfer.senderId : transfer.receiverId;
      const row = totals.get(other) ?? { PEN: 0n, USD: 0n };
      row[currency] += receives ? transfer.amountMinor : -transfer.amountMinor;
      totals.set(other, row);
    }
  return [...totals].map(([id, amounts]) => ({
    id,
    name: names.get(id) ?? "Participante",
    PEN: amounts.PEN.toString(),
    USD: amounts.USD.toString(),
    spaceCount: 1,
    spaceName: space.name,
    apart: space.id,
    consolidated: true,
  }));
}
