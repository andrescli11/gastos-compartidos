"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { isIndividual } from "@/domain/money";
import { usersApi } from "./users-client";
import styles from "./reparto.module.css";

export type OpenSplits = Record<
  string,
  { people: number | null; joined: number }
>;
/** My expenses that people are joining; `mark` reads them again. */
export function useOpenSplits(mark: unknown) {
  const [open, setOpen] = useState<OpenSplits>({});
  useEffect(() => {
    let active = true;
    // Without this answer the list is still complete.
    void usersApi<{ open?: OpenSplits }>("/api/repartos")
      .then((answer) => active && setOpen(answer.open ?? {}))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [mark]);
  return open;
}
type Listed = Parameters<typeof isIndividual>[0] & {
  id: string;
  description: string;
  covers?: readonly unknown[];
};
/** Only what I paid and is still entirely mine. */
export const invitable = (expense: Listed, me: string | null) =>
  expense.payerId === me && isIndividual(expense) && !expense.covers?.length;

export default function SplitLink({
  expense,
  split,
}: {
  expense: Listed;
  split?: OpenSplits[string];
}) {
  const href = "/reparto?gasto=" + expense.id;
  if (!split)
    return (
      <Link
        href={href}
        aria-label={`Invitar a unirse a ${expense.description}`}
      >
        Invitar a unirse
      </Link>
    );
  return (
    <>
      <span
        className={styles.badge}
        title="Mientras está abierto, el gasto cuenta como tuyo y no cambia ningún saldo."
      >
        Reparto abierto ·{" "}
        {split.people
          ? `${split.joined} de ${split.people} personas`
          : split.joined === 1
            ? "nadie se ha unido"
            : `${split.joined} personas`}
      </span>
      <Link href={href} aria-label={`Ver reparto de ${expense.description}`}>
        Ver reparto
      </Link>
    </>
  );
}
