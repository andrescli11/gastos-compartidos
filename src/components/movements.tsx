"use client";

import { useEffect, useState, type ReactNode } from "react";
import {
  ArrowsLeftRightIcon,
  CaretDownIcon,
  CaretRightIcon,
  CaretUpIcon,
} from "@phosphor-icons/react";
import { formatMoney, type Currency } from "@/domain/money";
import {
  paymentNotes,
  paymentTitle,
  signedAmount,
  subtotal,
  type PaymentMovement,
  type StatementRow,
} from "@/domain/movements";
import { spaceApi } from "./space-client";
import styles from "./movements.module.css";

const LAST = 5;
type Name = (id: string) => string;
type Reader = readonly (string | null)[];
export const movementDate = (value: string | null | undefined) =>
  value?.slice(0, 10).split("-").reverse().join("/") ?? "";
const magnitude = (value: string | bigint, currency: Currency) => {
  const amount = BigInt(value);
  return formatMoney(amount < 0n ? -amount : amount, currency);
};
/** An instant as a day here, not in UTC. */
const recordedOn = (value: string) =>
  new Intl.DateTimeFormat("es-PE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "America/Lima",
  }).format(new Date(value));

export function PaymentIcon() {
  return (
    <span className={styles.icon} aria-hidden="true">
      <ArrowsLeftRightIcon size={17} />
    </span>
  );
}
const off = (payment: PaymentMovement) =>
  payment.state === "rejected" || payment.state === "voided";
export function PaymentValue({ payment }: { payment: PaymentMovement }) {
  const text = formatMoney(BigInt(payment.amountMinor), payment.currency);
  return off(payment) ? <s>{text}</s> : <strong>{text}</strong>;
}

/** A payment among the expenses of a space; it opens its detail. */
export function PaymentCard({
  payment,
  me,
  name,
  onOpen,
}: {
  payment: PaymentMovement;
  me: Reader;
  name: Name;
  onOpen: (payment: PaymentMovement) => void;
}) {
  return (
    <button
      type="button"
      className={`${styles.row} ${styles.card}`}
      onClick={() => onOpen(payment)}
    >
      <PaymentIcon />
      <span className={styles.text}>
        <strong>{paymentTitle(payment, me, name)}</strong>
        <small>
          {[movementDate(payment.date), ...paymentNotes(payment)]
            .filter(Boolean)
            .join(" · ")}
        </small>
      </span>
      <span className={styles.amount}>
        <PaymentValue payment={payment} />
      </span>
      <span className={styles.caret}>
        <CaretRightIcon size={18} aria-hidden="true" />
      </span>
    </button>
  );
}

/** The account with one person: its last lines, the earlier ones and the balance. */
export function Statement({
  rows,
  me,
  person,
  other,
  name,
  action,
  disabled,
  onOpen,
  children,
}: {
  rows: StatementRow[];
  me: Reader;
  /** Whose account it is; without it, of who is reading. */
  person?: string;
  /** How the other person is called. */
  other: string;
  name: Name;
  action?: (row: StatementRow) => ReactNode;
  disabled?: boolean;
  onOpen: (payment: PaymentMovement) => void;
  /** The balance it adds up to. */
  children?: ReactNode;
}) {
  const [all, setAll] = useState(false);
  const earlier = rows.length > LAST + 1 ? rows.slice(LAST) : [];
  const shown = earlier.length && !all ? rows.slice(0, LAST) : rows;
  function notes(row: StatementRow) {
    if (row.kind === "adjustment") return [];
    if (row.kind === "payment")
      return [movementDate(row.date), ...paymentNotes(row)];
    const receives = BigInt(row.amountMinor) > 0n;
    const left = BigInt(row.remainingMinor);
    const total = BigInt(row.amountMinor);
    const status =
      left === 0n
        ? "Pagado"
        : left !== (total < 0n ? -total : total)
          ? `Faltan ${formatMoney(left, row.currency).replace(" ", "\u00a0")}`
          : "";
    return [
      movementDate(row.date),
      !receives
        ? `Pagó ${other}`
        : status
          ? ""
          : person
            ? `Pagó ${person}`
            : "Pagaste tú",
      status,
    ];
  }
  function part(row: StatementRow) {
    if (row.kind !== "expense") return null;
    const text = row.partOf
      ? `Incluye la parte de ${new Intl.ListFormat("es").format(row.partOf.map(name))}`
      : row.paidToId
        ? `Quien la cobra se la paga a ${name(row.paidToId)}`
        : "";
    return text ? <small>{text}</small> : null;
  }
  return (
    <>
      <ul className={styles.list}>
        {shown.map((row) => {
          const amount =
            row.kind === "payment" && row.state !== "confirmed" ? (
              off(row) ? (
                <s>{formatMoney(BigInt(row.amountMinor), row.currency)}</s>
              ) : (
                formatMoney(BigInt(row.amountMinor), row.currency)
              )
            ) : (
              signedAmount(row.effectMinor, row.currency)
            );
          const small = notes(row).filter(Boolean).join(" · ");
          return (
            <li key={row.key} data-movement={row.kind}>
              {row.kind === "payment" ? (
                <button
                  type="button"
                  className={styles.row}
                  disabled={disabled}
                  onClick={() => onOpen(row)}
                >
                  <PaymentIcon />
                  <span className={styles.text}>
                    <strong>{paymentTitle(row, me, name)}</strong>
                    <small>{small}</small>
                  </span>
                  <span className={styles.amount}>
                    {off(row) ? amount : <strong>{amount}</strong>}
                  </span>
                </button>
              ) : (
                <div className={styles.row}>
                  <span className={styles.text}>
                    <span>{row.description}</span>
                    {small ? <small>{small}</small> : null}
                    {part(row)}
                    {action?.(row)}
                  </span>
                  <span className={styles.amount}>{amount}</span>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {earlier.length ? (
        <div className={styles.fold}>
          <button
            type="button"
            aria-expanded={all}
            onClick={() => setAll(!all)}
          >
            {all ? "Ver menos" : `Ver ${earlier.length} anteriores`}
            {all ? (
              <CaretUpIcon size={16} aria-hidden="true" />
            ) : (
              <CaretDownIcon size={16} aria-hidden="true" />
            )}
          </button>
          {all ? null : (
            <span className={styles.amount}>
              {subtotal(earlier)
                .map((one) => signedAmount(one.amountMinor, one.currency))
                .join(" · ")}
            </span>
          )}
        </div>
      ) : null}
      {children}
    </>
  );
}
export function StatementGuide({
  person,
  other,
}: {
  /** Without it, it is who reads. */
  person?: string;
  other: string;
}) {
  return (
    <p className={styles.guide}>
      + {person ? `a favor de ${person}` : "a tu favor"} · − a favor de {other}
    </p>
  );
}
export function StatementTotal({
  label,
  amount,
}: {
  label: string;
  amount: string;
}) {
  return (
    <p className={styles.total}>
      <span>{label}</span> <span className={styles.amount}>{amount}</span>
    </p>
  );
}
export const statementAction = styles.act;
export const paymentName = styles.name;
export const typeFilter = styles.type;

type Receipt = {
  currency: Currency;
  amountMinor: string;
  confirmedBy: string | null;
  createdAt: string;
  spaces: { name: string; amountMinor: string }[];
};
function moneyLabel(payment: PaymentMovement, me: Reader) {
  return payment.receiverId && me.includes(payment.receiverId)
    ? "Dinero recibido"
    : payment.senderId && me.includes(payment.senderId)
      ? "Dinero pagado"
      : "Dinero transferido";
}
/** A settlement of the home: how much of it went to each space. */
function HomePayment({
  payment,
  me,
}: {
  payment: PaymentMovement;
  me: Reader;
}) {
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void spaceApi<{ receipt: Receipt }>(`?receipt=${payment.id}`, {
      signal: controller.signal,
    })
      .then((data) => setReceipt(data.receipt))
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [payment.id]);
  if (failed)
    return (
      <>
        <p className={styles.headline}>
          {formatMoney(BigInt(payment.amountMinor), payment.currency)}
        </p>
        <p className={styles.muted}>
          Es lo que se aplicó en este espacio. El pago completo pudo cubrir
          también otros.
        </p>
      </>
    );
  if (!receipt) return <p role="status">Cargando el pago…</p>;
  return (
    <>
      <p className={styles.headline}>
        {formatMoney(BigInt(receipt.amountMinor), receipt.currency)}
      </p>
      <div>
        <h3>En qué espacios se aplicó</h3>
        <ul className={styles.lines}>
          {receipt.spaces.map((space, index) => (
            <li key={index}>
              <span className={styles.text}>{space.name}</span>
              <span className={styles.amount}>
                {BigInt(space.amountMinor) < 0n ? "− " : ""}
                {magnitude(space.amountMinor, receipt.currency)}
              </span>
            </li>
          ))}
          <li className={styles.sum}>
            <span>{moneyLabel(payment, me)}</span>
            <span className={styles.amount}>
              {formatMoney(BigInt(receipt.amountMinor), receipt.currency)}
            </span>
          </li>
        </ul>
      </div>
      <p className={styles.muted}>
        {receipt.confirmedBy
          ? `Lo confirmó ${receipt.confirmedBy} el ${recordedOn(receipt.createdAt)}. `
          : ""}
        Canceló todo lo pendiente entre ustedes hasta ese momento.
      </p>
    </>
  );
}

/** What a payment covered. Its title is that of the window that shows it. */
export function PaymentDetail({
  payment,
  me,
  name,
  place,
  children,
}: {
  payment: PaymentMovement;
  me: Reader;
  name: Name;
  place?: string;
  /** What can be done with it. */
  children?: ReactNode;
}) {
  const { covers, currency, receiverId } = payment;
  const transfer = !!receiverId;
  const several = payment.source === "group";
  // Without money, each side is a debt that cancelled the other.
  const reference = receiverId ?? payment.people.find((id) => me.includes(id));
  return (
    <div className={styles.detail}>
      <p className={styles.muted}>
        {[movementDate(payment.date), ...paymentNotes(payment), place]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {payment.source === "home" ? (
        <HomePayment payment={payment} me={me} />
      ) : (
        <>
          {transfer ? (
            <p className={styles.headline}>
              {off(payment) ? (
                <s>{formatMoney(BigInt(payment.amountMinor), currency)}</s>
              ) : (
                formatMoney(BigInt(payment.amountMinor), currency)
              )}
            </p>
          ) : (
            <p>Unas deudas cancelaron otras. No se movió dinero.</p>
          )}
          {covers.length ? (
            <div>
              <h3>{off(payment) ? "Qué incluía" : "Qué cubrió"}</h3>
              <ul className={styles.lines}>
                {covers.map((part, index) => {
                  const minus = !several && part.receiverId !== reference;
                  const left =
                    payment.state === "confirmed" &&
                    BigInt(part.remainingMinor) > 0n;
                  return (
                    <li key={index}>
                      <span className={styles.text}>
                        <span>
                          {part.description}
                          {minus
                            ? `, que ${me.includes(part.receiverId) ? "pagaste tú" : `pagó ${name(part.receiverId)}`}`
                            : ""}
                        </span>
                        <small>
                          {[
                            movementDate(part.spentOn),
                            several
                              ? `${name(part.senderId)} a ${name(part.receiverId)}`
                              : "",
                            minus ? "Se descontó" : "",
                            left
                              ? `Quedan ${formatMoney(BigInt(part.remainingMinor), currency)} por pagar`
                              : "",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </small>
                      </span>
                      <span className={styles.amount}>
                        {minus ? "− " : ""}
                        {formatMoney(BigInt(part.amountMinor), currency)}
                      </span>
                    </li>
                  );
                })}
                {transfer && !several ? (
                  <li className={styles.sum}>
                    <span>{moneyLabel(payment, me)}</span>
                    <span className={styles.amount}>
                      {formatMoney(BigInt(payment.amountMinor), currency)}
                    </span>
                  </li>
                ) : null}
              </ul>
            </div>
          ) : (
            <p className={styles.muted}>
              Este registro no indica qué gastos cubrió.
            </p>
          )}
          {payment.createdAt ? (
            <p className={styles.muted}>
              Se registró en la app el {recordedOn(payment.createdAt)}.
            </p>
          ) : null}
        </>
      )}
      {children}
    </div>
  );
}
