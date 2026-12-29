"use client";
import { encode } from "uqr";
import { useMemo, type ReactNode } from "react";
import { formatMoney, parseMoney, type Currency } from "@/domain/money";
import {
  chosenAmount,
  chosenItems,
  invitedShares,
  joinWords,
  type Invite,
  type InviteChoice,
  type InvitePerson,
} from "@/domain/invite";
import { shortDate } from "./expense-guide";
import styles from "./reparto.module.css";

export const money = (minor: string | bigint, currency: Currency) =>
  formatMoney(BigInt(minor), currency);
export const plain = (minor: string | bigint) =>
  `${BigInt(minor) / 100n}.${(BigInt(minor) % 100n).toString().padStart(2, "0")}`;
export const symbol = (currency: Currency) =>
  currency === "PEN" ? "S/" : "US$";
export const cents = (text: string) => {
  try {
    return parseMoney(text.trim());
  } catch {
    return null;
  }
};
export const paidLine = (invite: Pick<Invite, "owner" | "expense">) =>
  `${invite.owner} pagó ${money(invite.expense.amountMinor, invite.expense.currency)} · ${shortDate(invite.expense.spentOn)}`;

export function QrCode({ text }: { text: string }) {
  const { path, size } = useMemo(() => {
    const code = encode(text, { ecc: "M", border: 0 });
    return {
      size: code.size,
      path: code.data
        .flatMap((line, y) =>
          line.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : "")),
        )
        .join(""),
    };
  }, [text]);
  return (
    <svg
      viewBox={`-4 -4 ${size + 8} ${size + 8}`}
      width={230}
      height={230}
      role="img"
      aria-label="Código QR del gasto"
      shapeRendering="crispEdges"
    >
      <rect x={-4} y={-4} width={size + 8} height={size + 8} fill="#fff" />
      <path d={path} fill="#1c3328" />
    </svg>
  );
}

export function Option({
  type = "radio",
  group,
  checked,
  disabled = false,
  title,
  detail,
  aside,
  onChange,
}: {
  type?: "radio" | "checkbox";
  group: string;
  checked: boolean;
  disabled?: boolean;
  title: ReactNode;
  detail?: ReactNode;
  aside?: ReactNode;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className={styles.option}>
      <input
        type={type}
        name={group}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        {title}
        {detail ? <small>{detail}</small> : null}
      </span>
      {aside ? <b>{aside}</b> : null}
    </label>
  );
}

export function PersonLine({
  name,
  detail,
  amount,
  missing = false,
}: {
  name: string;
  detail?: ReactNode;
  amount?: ReactNode;
  missing?: boolean;
}) {
  return (
    <li>
      <span className={styles.avatar} data-missing={missing} aria-hidden="true">
        {missing ? "?" : name.trim().charAt(0).toUpperCase()}
      </span>
      <span>
        <strong>{name}</strong>
        {detail ? <small>{detail}</small> : null}
      </span>
      {amount !== undefined ? <b>{amount}</b> : null}
    </li>
  );
}

export const named = (person: InvitePerson) =>
  person.me ? `${person.name} (tú)` : person.name;
/** What each one had, in the same words as the bill. */
export function had(invite: Invite, person: InvitePerson) {
  return joinWords(
    chosenItems(person).map((index) => invite.expense.items[index].name),
  );
}

/** What I had, or how much: it only counts when «Listo» is pressed. */
export function MyShare({
  invite,
  value,
  onChange,
  busy,
  onDone,
  onBack,
  back,
}: {
  invite: Invite;
  /** The items by their place in the list, or the text of the amount. */
  value: number[] | string;
  onChange: (value: number[] | string) => void;
  busy: boolean;
  onDone: (choice: InviteChoice | null) => void;
  onBack?: () => void;
  back?: string;
}) {
  const { currency, items, amountMinor } = invite.expense;
  const me = invite.list.find((person) => person.me)!;
  const actions = (choice: InviteChoice | null | undefined) => (
    <>
      <button
        type="button"
        className={styles.primary}
        disabled={busy || choice === undefined}
        onClick={() => onDone(choice ?? null)}
      >
        {busy ? "Guardando…" : "Listo"}
      </button>
      {onBack ? (
        <button
          type="button"
          className={`${styles.link} ${styles.center}`}
          disabled={busy}
          onClick={onBack}
        >
          {back}
        </button>
      ) : null}
    </>
  );
  if (invite.mode === "amount") {
    const text = String(value);
    const taken = BigInt(invite.takenMinor ?? "0") - chosenAmount(me);
    const free = BigInt(amountMinor) - taken;
    const mine = text.trim() ? cents(text) : 0n;
    const over = mine !== null && mine > free;
    return (
      <div className={styles.stack}>
        <label className={`${styles.field} ${styles.big}`}>
          ¿Cuánto te toca? ({symbol(currency)})
          <input
            inputMode="decimal"
            autoComplete="off"
            value={text}
            disabled={busy}
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
        {over || (mine === null && text.trim()) ? (
          <p className={styles.warning} role="alert">
            {over
              ? `No puedes pasar de ${money(free, currency)}, que es lo que falta repartir.`
              : "Escribe un monto como 25.50."}
          </p>
        ) : null}
        <div className={styles.box}>
          <p className={styles.row}>
            <strong>Total</strong>
            <strong>{money(amountMinor, currency)}</strong>
          </p>
          <p className={styles.row}>
            <span>Ya indicado por otros</span>
            <span>{money(taken, currency)}</span>
          </p>
          <p className={styles.row}>
            <span>Tu parte</span>
            <span>{money(over || !mine ? 0n : mine, currency)}</span>
          </p>
          <p className={styles.row}>
            <span>Quedaría por repartir</span>
            <span>{money(over || !mine ? free : free - mine, currency)}</span>
          </p>
        </div>
        <div className={styles.actions}>
          {actions(
            mine === null || over || mine === 0n
              ? undefined
              : { amount: mine.toString() },
          )}
        </div>
      </div>
    );
  }
  const mine = Array.isArray(value) ? value : [];
  const seen: Invite = {
    ...invite,
    list: invite.list.map((person) =>
      person.me ? { ...person, choice: { items: mine } } : person,
    ),
  };
  const part = invitedShares(seen).shares.get(me.id) ?? 0n;
  const extras = items.filter((item) => item.extra);
  const others = (index: number) =>
    invite.list
      .filter((person) => !person.me && chosenItems(person).includes(index))
      .map((person) => person.name);
  return (
    <div className={styles.columns} data-kind="items">
      <fieldset disabled={busy}>
        <legend>Marca lo que consumiste</legend>
        {items.map((item, index) => {
          if (item.extra) return null;
          const chosen = mine.includes(index);
          const rest = others(index);
          return (
            <Option
              key={index}
              type="checkbox"
              group="consumido"
              checked={chosen}
              title={item.name}
              detail={
                chosen
                  ? rest.length
                    ? joinWords([...rest, "tú"])
                    : "Solo tú"
                  : rest.length
                    ? joinWords(rest)
                    : "Nadie lo marcó"
              }
              aside={money(item.amountMinor, currency)}
              onChange={(checked) =>
                onChange(
                  checked
                    ? [...mine, index].sort((a, b) => a - b)
                    : mine.filter((one) => one !== index),
                )
              }
            />
          );
        })}
      </fieldset>
      <div className={styles.stack}>
        <div className={styles.box} aria-live="polite">
          <p className={styles.row}>
            <strong>Tu parte por ahora</strong>
            <strong>{money(part, currency)}</strong>
          </p>
          {extras.length ? (
            <p className={styles.soft}>
              Incluye{" "}
              {joinWords(
                extras.map((item) => item.name.toLocaleLowerCase("es")),
              )}
              , según lo que consumió cada uno.
            </p>
          ) : null}
        </div>
        <p className={styles.soft}>
          Si varios marcan lo mismo, se divide entre ellos.
        </p>
        <div className={styles.actions}>
          {actions(mine.length ? { items: mine } : undefined)}
        </div>
      </div>
    </div>
  );
}
/** What was already said, to start from there. */
export const startingShare = (invite: Invite): number[] | string => {
  const me = invite.list.find((person) => person.me);
  return invite.mode === "amount"
    ? me && chosenAmount(me)
      ? plain(chosenAmount(me))
      : ""
    : me
      ? chosenItems(me)
      : [];
};
