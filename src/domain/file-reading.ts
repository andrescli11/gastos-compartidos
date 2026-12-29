import { signed } from "./expense-items.ts";

/** What the reading rules need to know of an attached file. */
export type Attached = { n: number; kind: string; name: string; bytes: number };
/** What they need to know of an expense that was read. */
export type Found = {
  id: string;
  /** Files it comes from, by their number in the conversation. */
  files: number[];
  description: string;
  spentOn: string;
  amount: string;
  currency: string;
  items: number;
  /** Its total is missing or its items do not add up to it. */
  incomplete: boolean;
};

/** Consecutive files that travel together, without going over either limit. */
export function groupFiles<T extends { bytes: number }>(
  files: T[],
  limit: { files: number; bytes: number },
): T[][] {
  const groups: T[][] = [];
  let bytes = 0;
  for (const file of files) {
    const last = groups.at(-1);
    if (last && last.length < limit.files && bytes + file.bytes <= limit.bytes)
      last.push(file);
    else {
      groups.push([file]);
      bytes = 0;
    }
    bytes += file.bytes;
  }
  return groups;
}

/**
 * A receipt photographed in two parts may end up in two groups. Those pairs of
 * photos are read again together, only when one of the halves is incomplete
 * or gave no expense.
 */
export function cutReceipts(
  groups: Pick<Attached, "n" | "kind">[][],
  found: Pick<Found, "id" | "files" | "incomplete">[],
) {
  const cuts: { files: number[]; ids: string[] }[] = [];
  for (let at = 1; at < groups.length; at++) {
    const before = groups[at - 1].at(-1)!;
    const after = groups[at][0];
    if (
      before.kind !== "image" ||
      after.kind !== "image" ||
      after.n !== before.n + 1
    )
      continue;
    const near = found.filter(
      ({ files }) => files.includes(before.n) || files.includes(after.n),
    );
    // A half may also have been taken for something that is not an expense.
    const seen = [before.n, after.n].every((n) =>
      near.some((expense) => expense.files.includes(n)),
    );
    if (seen && !near.some((expense) => expense.incomplete)) continue;
    // Whatever else is in those photos will be read again too: it is replaced.
    const all = new Set([before.n, after.n]);
    let taken: typeof near = [];
    for (let size = 0; size !== all.size;) {
      size = all.size;
      taken = found.filter((one) => one.files.some((n) => all.has(n)));
      for (const one of taken) for (const n of one.files) all.add(n);
    }
    const files = [...all].sort((one, other) => one - other);
    const ids = taken.map((expense) => expense.id);
    // The same expense cannot be put together twice at once.
    if (cuts.some((cut) => cut.ids.some((id) => ids.includes(id)))) continue;
    cuts.push({ files, ids });
  }
  return cuts;
}

/** Expenses of different files with the same date, amount and currency. */
export function lookAlike<
  T extends Pick<Found, "files" | "spentOn" | "amount" | "currency">,
>(found: T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const expense of found) {
    const amount = signed(expense.amount);
    if (!expense.files.length || !expense.spentOn || !amount) continue;
    const key = [expense.spentOn, amount, expense.currency].join("/");
    const group = groups.get(key) ?? [];
    // Two equal lines of one document are two purchases.
    if (
      group.some((other) => other.files.some((n) => expense.files.includes(n)))
    )
      continue;
    groups.set(key, [...group, expense]);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

const list = (names: string[]) =>
  names.length > 3
    ? `${names.slice(0, 3).join(", ")} y ${names.length - 3} más`
    : new Intl.ListFormat("es", { type: "conjunction" }).format(names);

/** One summary for the whole reading, without asking the model for it. */
export function readingSummary({
  read,
  total,
  found,
  doubts,
}: {
  read: Attached[];
  total: number;
  found: Pick<Found, "files">[];
  /** What the model warned about in each group. */
  doubts: string[];
}) {
  const from = new Set(found.flatMap((expense) => expense.files));
  const joined = found.filter((expense) => expense.files.length > 1).length;
  // Without knowing where every expense comes from, no file can be called empty.
  const empty = found.every((expense) => expense.files.length)
    ? read.filter((file) => !from.has(file.n))
    : [];
  const files =
    read.length < total
      ? `Leí ${read.length} de ${total} archivos`
      : total === 1
        ? "Leí el archivo"
        : `Leí los ${total} archivos`;
  return [
    found.length
      ? `${files} y encontré ${found.length === 1 ? "1 gasto" : `${found.length} gastos`}.`
      : `${files} y no encontré gastos.`,
    joined
      ? `Junté los archivos que eran ${joined === 1 ? "de un mismo gasto" : `del mismo gasto en ${joined} casos`}.`
      : "",
    found.length && empty.length
      ? `Sin gastos: ${list(empty.map((file) => file.name))}.`
      : "",
    ...new Set(
      doubts
        .map((doubt) => doubt.trim())
        .filter((doubt) => doubt && !/^listo\W*$/i.test(doubt)),
    ),
  ]
    .filter(Boolean)
    .join(" ");
}
