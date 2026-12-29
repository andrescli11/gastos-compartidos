"use client";
import { useId, useState } from "react";
import { formatMoney, parseMoney, type Currency } from "@/domain/money";
import {
  debtsOf,
  isPayer,
  manager,
  payersProblem,
  type Paid,
  type WithPayers,
} from "@/domain/payers";
import styles from "./paid-by.module.css";

type Person = { id: string; displayName: string };
export type PaidValue = { payerId: string; payers?: Paid[] };
const text = (minor: string) =>
  /^\d+$/.test(minor)
    ? `${BigInt(minor) / 100n}.${(BigInt(minor) % 100n).toString().padStart(2, "0")}`
    : "";
const cents = (value: string) => {
  try {
    return parseMoney(value.trim()).toString();
  } catch {
    return "";
  }
};
const money = (minor: string | bigint, currency: Currency | "") =>
  currency
    ? formatMoney(BigInt(minor || "0"), currency)
    : text(String(minor || "0"));

/** Who put money and how much; what is typed applies at once. */
export function PayersPanel({
  people,
  me,
  canAct,
  value,
  total,
  currency,
  label = "",
  disabled = false,
  onChange,
  onDone,
}: {
  people: Person[];
  me: string | null;
  canAct: (id: string) => boolean;
  value: PaidValue;
  /** In minor units; empty while it is not known. */
  total: string;
  currency: Currency | "";
  /** Tells one expense from another in the same page. */
  label?: string;
  disabled?: boolean;
  onChange: (value: PaidValue) => void;
  onDone?: () => void;
}) {
  const id = useId();
  const [amounts, setAmounts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (value.payers ?? [{ participantId: value.payerId, amountMinor: "" }])
        .filter((one) => one.participantId)
        .map((one) => [one.participantId, text(one.amountMinor)]),
    ),
  );
  const [tried, setTried] = useState(false);
  const order = [
    ...people.filter((person) => person.id === me),
    ...people.filter((person) => person.id !== me),
  ];
  const chosen = order.filter((person) => person.id in amounts);
  const sum = (values: Record<string, string>) =>
    Object.values(values).reduce(
      (all, value) => all + BigInt(cents(value) || "0"),
      0n,
    );
  const problem = payersProblem(value.payers, total, currency, canAct);
  function apply(next: Record<string, string>) {
    setAmounts(next);
    const payers = order
      .filter((person) => person.id in next)
      .map((person) => ({
        participantId: person.id,
        amountMinor: cents(next[person.id]),
      }));
    onChange({ payerId: manager(payers, value.payerId, me, canAct), payers });
  }
  function toggle(person: string, on: boolean) {
    const next = { ...amounts };
    if (!on) delete next[person];
    else {
      const left = BigInt(total || "0") - sum(amounts);
      // Once everybody else has theirs, what is left is this person's.
      next[person] =
        chosen.length &&
        chosen.every((one) => cents(amounts[one.id])) &&
        left > 0n
          ? text(left.toString())
          : "";
    }
    apply(next);
  }
  function evenly() {
    const ids = (chosen.length > 1 ? chosen : order).map((person) => person.id);
    const all = BigInt(total || "0");
    const count = BigInt(ids.length);
    if (all < count) return;
    apply(
      Object.fromEntries(
        ids.map((one, index) => [
          one,
          text(
            (all / count + (BigInt(index) < all % count ? 1n : 0n)).toString(),
          ),
        ]),
      ),
    );
  }
  return (
    <fieldset className={styles.panel}>
      <legend>¿Quiénes pagaron?</legend>
      {order.map((person) => {
        const on = person.id in amounts;
        return (
          <div className={styles.person} key={person.id}>
            <label>
              <input
                type="checkbox"
                aria-label={`${person.displayName} pagó${label ? ` ${label}` : ""}`}
                checked={on}
                disabled={disabled}
                onChange={(event) => toggle(person.id, event.target.checked)}
              />
              <span>
                {person.displayName}
                {person.id === me ? " (tú)" : ""}
              </span>
            </label>
            {on ? (
              <span className={styles.amount}>
                <span aria-hidden="true">
                  {currency === "USD" ? "US$" : "S/"}
                </span>
                <input
                  inputMode="decimal"
                  maxLength={15}
                  placeholder="0.00"
                  aria-label={`Cuánto puso ${person.displayName}${label ? ` ${label}` : ""}`}
                  value={amounts[person.id]}
                  disabled={disabled}
                  onChange={(event) =>
                    apply({ ...amounts, [person.id]: event.target.value })
                  }
                />
              </span>
            ) : null}
          </div>
        );
      })}
      <button
        type="button"
        className={styles.link}
        disabled={disabled || !total}
        onClick={evenly}
      >
        Todos pusieron lo mismo
      </button>
      <p
        id={`${id}-estado`}
        role="status"
        className={problem && (tried || sum(amounts) > 0n) ? styles.wrong : ""}
      >
        {problem ||
          (value.payers
            ? `Suma ${money(sum(amounts), currency)}, el total del gasto.`
            : "Marca a quienes pusieron dinero y escribe cuánto puso cada uno.")}
      </p>
      <div className={styles.actions}>
        {onDone ? (
          <button
            type="button"
            className={styles.done}
            disabled={disabled}
            aria-describedby={`${id}-estado`}
            onClick={() => {
              setTried(true);
              if (value.payers && !problem) onDone();
            }}
          >
            Listo
          </button>
        ) : null}
        <button
          type="button"
          className={styles.link}
          disabled={disabled}
          onClick={() => onChange({ payerId: value.payerId })}
        >
          Pagó una sola persona
        </button>
      </div>
    </fieldset>
  );
}

/** «Pagado por» of a form: one person, or several with what each one put. */
export default function PaidBy({
  onChange,
  ...props
}: Omit<Parameters<typeof PayersPanel>[0], "onDone">) {
  const { people, me, canAct, value, total, currency, disabled } = props;
  const label = props.label ? ` ${props.label}` : "";
  const [open, setOpen] = useState(false);
  const panel = open || (value.payers && value.payers.length < 2);
  if (panel)
    return (
      <PayersPanel
        {...props}
        onChange={(next) => {
          if (!next.payers) setOpen(false);
          onChange(next);
        }}
        onDone={() => setOpen(false)}
      />
    );
  const name = (id: string) =>
    (people.find((person) => person.id === id)?.displayName ?? "") +
    (id === me ? " (tú)" : "");
  if (value.payers) {
    const problem = payersProblem(value.payers, total, currency, canAct);
    return (
      <div
        className={styles.block}
        role="group"
        aria-label={`Pagado por${label}`}
      >
        <div className={styles.head}>
          <span>Pagado por</span>
          <button
            type="button"
            className={styles.link}
            disabled={disabled}
            aria-label={`Cambiar quién pagó${label}`}
            onClick={() => setOpen(true)}
          >
            Cambiar
          </button>
        </div>
        <ul>
          {value.payers.map((one) => (
            <li key={one.participantId}>
              <span>{name(one.participantId)}</span>
              <strong>{money(one.amountMinor, currency)}</strong>
            </li>
          ))}
        </ul>
        {problem ? <p className={styles.wrong}>{problem}</p> : null}
      </div>
    );
  }
  return (
    <div className={styles.single}>
      <label>
        Pagado por
        <select
          aria-label={`Pagado por${label}`}
          disabled={
            disabled ||
            (people.filter((person) => canAct(person.id)).length < 2 &&
              !!value.payerId)
          }
          value={value.payerId}
          onChange={(event) => onChange({ payerId: event.target.value })}
        >
          {!value.payerId ? <option value="">Seleccionar</option> : null}
          {people.map((person) => (
            <option
              key={person.id}
              value={person.id}
              disabled={!canAct(person.id)}
            >
              {person.displayName}
            </option>
          ))}
        </select>
      </label>
      {people.length > 1 ? (
        <button
          type="button"
          className={styles.link}
          disabled={disabled}
          aria-label={`Pagaron varias personas${label}`}
          onClick={() => setOpen(true)}
        >
          Pagaron varias personas
        </button>
      ) : null}
    </div>
  );
}

/** What each one put, their share, and who owes whom. */
export function WhoOwes({
  expense,
  currency,
  me,
  name,
  order,
}: {
  expense: WithPayers & { splits: Paid[] };
  currency: Currency;
  me: string | null;
  name: (id: string) => string;
  /** Everybody, in the order they are listed. */
  order: string[];
}) {
  const share = (id: string) =>
    expense.splits.find((one) => one.participantId === id)?.amountMinor;
  const put = (id: string) =>
    expense.payers?.find((one) => one.participantId === id)?.amountMinor;
  const plain = (minor: string) => text(minor);
  const debts = debtsOf(expense);
  const who = (id: string) => (id === me ? "ti" : name(id));
  return (
    <div className={styles.result}>
      <ul>
        {order
          .filter((id) => share(id) || isPayer(expense, id))
          .map((id) => {
            const net = BigInt(put(id) ?? "0") - BigInt(share(id) ?? "0");
            return (
              <li key={id}>
                <span>
                  <strong>
                    {name(id)}
                    {id === me && name(id) !== "Tú" ? " (tú)" : ""}
                  </strong>
                  <small>
                    {[
                      put(id) ? `Puso ${plain(put(id)!)}` : "",
                      share(id)
                        ? `${put(id) ? "le" : "Le"} toca ${plain(share(id)!)}`
                        : "no participa",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </span>
                <strong>
                  {net > 0n ? "+ " : net < 0n ? "− " : ""}
                  {money(net < 0n ? -net : net, currency)}
                </strong>
              </li>
            );
          })}
      </ul>
      <h4>Quién le debe a quién</h4>
      {debts.length ? (
        <ul>
          {debts.map((debt) => (
            <li key={debt.from + debt.to}>
              <span>
                {debt.from === me ? "Tú" : name(debt.from)} a {who(debt.to)}
              </span>
              <strong>{money(debt.amountMinor, currency)}</strong>
            </li>
          ))}
        </ul>
      ) : (
        <p>Nadie le debe a nadie: cada uno puso lo que le toca.</p>
      )}
      <p>Se cruzan los montos para que haya la menor cantidad de pagos.</p>
    </div>
  );
}
