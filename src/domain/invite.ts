import type { ExpenseItem } from "./expense-items.ts";
import { itemShares } from "./expense-items.ts";
import { equalSplit, type Currency } from "./money.ts";

/** ADR052: an expense whose people say what their share is, from a link. */
export type InviteMode = "items" | "amount" | "equal";
export type InviteChoice = { items: number[] } | { amount: string };
export type InvitePerson = {
  id: string;
  name: string;
  owner: boolean;
  me: boolean;
  /** Opened the link; somebody who only put money may not have yet. */
  joined: boolean;
  ready: boolean;
  /** Missing when it is of another person and amounts are typed. */
  choice?: InviteChoice | null;
  putMinor?: string | null;
  putState?: "said" | "confirmed" | "rejected" | null;
  shareMinor?: string | null;
  debts?: { other: string; fromMe: boolean; amountMinor: string }[] | null;
  /** Only for whoever created it. */
  user?: boolean;
  member?: boolean;
  /** Contacts with the same name, who may be the same person. */
  known?: { id: string; name: string; user: boolean; member: boolean }[] | null;
};
export type Invite = {
  mode: InviteMode;
  /** How many they are, whoever created it included; null when not known. */
  people: number | null;
  revision: number;
  state: "open" | "saved" | "cancelled";
  expired: boolean;
  expiresAt: string;
  owner: string;
  list: InvitePerson[];
  expense: {
    description: string;
    place: string | null;
    spentOn: string;
    amountMinor: string;
    currency: Currency;
    items: { name: string; amountMinor: string; extra: boolean }[];
  };
  takenMinor: string | null;
  /** With who had each thing, once it is saved. */
  items?: ExpenseItem[] | null;
};
export type OwnInvite = Invite & {
  id: string;
  expenseId: string;
  changed: boolean;
  space: {
    id: string;
    name: string;
    personal: boolean;
    canAdd: boolean;
    expenses: number;
  };
};
/** Who takes what nobody took: one person, or everybody equally. */
export type Rest = { to: string } | "all" | null;
const nobody = "?";

export const chosenItems = (person: InvitePerson) =>
  person.choice && "items" in person.choice ? person.choice.items : [];
export const chosenAmount = (person: InvitePerson) =>
  person.choice && "amount" in person.choice
    ? BigInt(person.choice.amount)
    : 0n;

/** Each one's share for now, and what is still nobody's. */
export function invitedShares(
  invite: Pick<Invite, "mode" | "people" | "list" | "expense">,
  rest: Rest = null,
) {
  const total = BigInt(invite.expense.amountMinor);
  const ids = invite.list.map((person) => person.id);
  const owner = invite.list.find((person) => person.owner)?.id;
  const shares = new Map<string, bigint>(ids.map((id) => [id, 0n]));
  const add = (id: string, amount: bigint) =>
    shares.set(id, (shares.get(id) ?? 0n) + amount);
  const takers = rest === "all" ? ids : rest ? [rest.to] : [nobody];
  let items: ExpenseItem[] | undefined;
  let left: string[] = [];
  if (invite.mode === "items") {
    items = invite.expense.items.map((item, index) => {
      const who = invite.list
        .filter((person) => chosenItems(person).includes(index))
        .map((person) => person.id);
      if (!item.extra && !who.length) left.push(item.name);
      return {
        name: item.name,
        amountMinor: item.amountMinor,
        participantIds: item.extra ? [] : who.length ? who : takers,
      };
    });
    if (left.length)
      left = [
        ...left,
        ...invite.expense.items
          .filter((item) => item.extra)
          .map((item) => item.name),
      ];
    for (const part of itemShares(items, owner))
      add(part.participantId, part.amountMinor);
  } else if (invite.mode === "amount") {
    for (const person of invite.list) add(person.id, chosenAmount(person));
    const missing = total - [...shares.values()].reduce((a, b) => a + b, 0n);
    if (missing > 0n) share(missing, takers);
  } else {
    const absent = Array.from(
      { length: Math.max(0, (invite.people ?? 0) - ids.length) },
      (_, index) => `${nobody}${index}`,
    );
    if (rest === "all") share(total, ids);
    else
      for (const part of equalSplit(total, [...ids, ...absent], owner))
        add(
          ids.includes(part.participantId)
            ? part.participantId
            : (rest?.to ?? nobody),
          part.amountMinor,
        );
  }
  /** Fewer cents than people: the first ones take them. */
  function share(amount: bigint, among: string[]) {
    const some =
      amount < BigInt(among.length) ? among.slice(0, Number(amount)) : among;
    for (const part of equalSplit(amount, some, owner))
      add(part.participantId, part.amountMinor);
  }
  const missing = shares.get(nobody) ?? 0n;
  shares.delete(nobody);
  return { shares, missing, left, items };
}

/** What was put and confirmed; the rest was put by whoever created it. */
export function confirmedPuts(invite: Pick<Invite, "list" | "expense">) {
  const puts = invite.list
    .filter((person) => person.putState === "confirmed" && person.putMinor)
    .map((person) => ({
      participantId: person.id,
      amountMinor: person.putMinor!,
    }));
  if (!puts.length) return undefined;
  const owner = invite.list.find((person) => person.owner)!.id;
  const rest =
    BigInt(invite.expense.amountMinor) -
    puts.reduce((sum, one) => sum + BigInt(one.amountMinor), 0n);
  return [{ participantId: owner, amountMinor: rest.toString() }, ...puts];
}

/** The extras, such as the tip, that follow what each one had. */
export const extrasOf = (invite: Pick<Invite, "expense">) =>
  invite.expense.items.filter((item) => item.extra);
/** «arroz con mariscos y propina». */
export const joinWords = (words: string[]) =>
  words.length < 2
    ? (words[0] ?? "")
    : `${words.slice(0, -1).join(", ")} y ${words.at(-1)}`;
export const inviteModes: Record<InviteMode, [string, string]> = {
  items: ["Por ítem", "Cada uno marca lo que consumió."],
  amount: ["Por monto", "Cada uno escribe cuánto le toca."],
  equal: ["Partes iguales", "Se divide entre quienes se unan."],
};
