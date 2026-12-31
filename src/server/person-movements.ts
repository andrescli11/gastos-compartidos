import { bilateralCards } from "../domain/bilateral-settlement.ts";
import {
  latestFirst,
  statement,
  type StatementRow,
} from "../domain/movements.ts";
import type { PaymentContext } from "./payment-repository.ts";

export type SharedSpace = {
  id: string;
  name: string;
  loose: boolean;
  me: string;
  other: string;
};
export type SpaceStatement = {
  /** Where each line is, which for Personal is not always the same place. */
  rows: (StatementRow & { spaceId: string })[];
  id: string;
  name: string;
  /** Who the reader is in each space, and what everybody is called. */
  me: string[];
  names: Record<string, string>;
};
/**
 * The account of the reader with one person, as each space shows it. The shared
 * expenses of Personal are one space here, as in the balances of the home.
 */
export function personMovements(
  shared: {
    space: SharedSpace;
    context: PaymentContext;
    participants: { id: string; displayName: string }[];
  }[],
): SpaceStatement[] {
  const spaces = new Map<string, SpaceStatement>();
  for (const { space, context, participants } of shared) {
    const card = bilateralCards(context, space.me).find(
      (one) => one.counterpartyId === space.other,
    );
    if (!card) continue;
    const rows = statement(context, space.me, card);
    if (!rows.length) continue;
    const id = space.loose ? "personal" : space.id;
    const group = spaces.get(id) ?? {
      id,
      name: space.name,
      rows: [],
      me: [],
      names: {},
    };
    group.rows.push(...rows.map((row) => ({ ...row, spaceId: space.id })));
    group.me.push(space.me);
    // Only who appears in these lines.
    const seen = new Set(
      rows.flatMap((row) => [
        ...(row.kind === "payment"
          ? [
              ...row.people,
              ...row.covers.flatMap((part) => [part.senderId, part.receiverId]),
            ]
          : row.kind === "expense"
            ? [...(row.partOf ?? []), ...(row.paidToId ? [row.paidToId] : [])]
            : []),
      ]),
    );
    seen.add(space.other);
    for (const one of participants)
      if (seen.has(one.id)) group.names[one.id] = one.displayName;
    spaces.set(id, group);
  }
  return [...spaces.values()].map((group) => ({
    ...group,
    rows: group.rows.sort(latestFirst),
  }));
}
