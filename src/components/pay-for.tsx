"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatMoney, type Currency } from "@/domain/money";
import { isPayer, paidBy, payerNames } from "@/domain/payers";
import type { ExpenseRecord } from "@/server/expense-repository";
import { spaceApi, spaceCommand, SpaceError } from "./space-client";
import SpaceModal from "./space-modal";
import styles from "./spaces-home.module.css";

type Part = { expense: string; person: string; version: number };
type Preview = {
  currency: Currency;
  amountMinor: string;
  balanceCurrency: Currency;
  /** The payer first, then whoever is paid for. */
  people: {
    id: string;
    name: string;
    beforeMinor: string;
    afterMinor: string;
  }[];
};
/** One part owed to somebody, which another person could pay. */
export type OwedPart = Part & {
  name: string;
  description: string;
  spentOn: string;
  amountMinor: string;
};
/** What to change of a saved expense: whose part, and whether it is undone. */
export type PayRequest = {
  expense: ExpenseRecord;
  person: string;
  undo: boolean;
};

const absolute = (value: string) => value.replace("-", "");
export const balance = (value: string, currency: Currency) =>
  value === "0"
    ? "Sin deuda"
    : `${value.startsWith("-") ? "Le debes" : "Te debe"} ${formatMoney(BigInt(absolute(value)), currency)}`;
export const listed = (names: string[]) =>
  new Intl.ListFormat("es", { type: "conjunction" }).format(names);

/** Whose parts of an expense somebody could still pay; the server decides again. */
export function payable(e: ExpenseRecord, me: string | null) {
  const covers = e.covers ?? [];
  if (
    !me ||
    isPayer(e, me) ||
    !e.settled ||
    covers.some((one) => one.participantId === me)
  )
    return [];
  return e.splits
    .filter(
      ({ participantId: id, amountMinor }) =>
        id !== me &&
        !isPayer(e, id) &&
        amountMinor !== "0" &&
        !e.settled?.includes(id) &&
        !covers.some((one) => one.participantId === id || one.byId === id),
    )
    .map((part) => part.participantId);
}
const coveredBy = (e: ExpenseRecord, me: string | null) =>
  (e.covers ?? []).filter((one) => !!me && one.byId === me);

/** Whose parts this person already pays, in sight without opening the split. */
export function PayingNote({
  expense: e,
  me,
  name,
  disabled = false,
  onUndo,
}: {
  expense: ExpenseRecord;
  me: string | null;
  name: (id: string) => string;
  disabled?: boolean;
  onUndo: (request: PayRequest) => void;
}) {
  const mine = coveredBy(e, me);
  if (!mine.length) return null;
  return (
    <ul className="pay-for-mine">
      {mine.map(({ participantId: id, gift }) => (
        <li key={id}>
          <span>
            {gift ? "Invitas a " : "Pagas por "}
            <strong>{name(id)}</strong>
            {gift ? "" : " · te lo debe"}
          </span>
          {!e.settled ? null : e.settled.includes(id) ? (
            <span>Ya se liquidó: no se puede deshacer</span>
          ) : (
            <button
              type="button"
              data-pay={e.id}
              disabled={disabled}
              aria-label={`Deshacer: dejar de pagar por ${name(id)} en ${e.description}`}
              onClick={() => onUndo({ expense: e, person: id, undo: true })}
            >
              Deshacer
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Opens the choice of whose part to pay, when there is somebody. */
export function PayButton({
  expense: e,
  me,
  disabled = false,
  onPick,
}: {
  expense: ExpenseRecord;
  me: string | null;
  disabled?: boolean;
  onPick: (expense: ExpenseRecord) => void;
}) {
  if (!payable(e, me).length) return null;
  const text = coveredBy(e, me).length
    ? "Pagar por alguien más"
    : "Pagar por otra persona";
  return (
    <button
      type="button"
      className="pay-for-open"
      data-pay={e.id}
      disabled={disabled}
      aria-label={`${text} en ${e.description}`}
      onClick={() => onPick(e)}
    >
      {text}
    </button>
  );
}

/** Under each person of a split: who pays that part, and what can be done. */
export function PartNote({
  expense: e,
  person,
  me,
  name,
  disabled = false,
  onChoose,
}: {
  expense: ExpenseRecord;
  person: string;
  me: string | null;
  name: (id: string) => string;
  disabled?: boolean;
  onChoose: (request: PayRequest) => void;
}) {
  const others = e.splits.some((part) => !isPayer(e, part.participantId));
  if (!others) return null;
  if (isPayer(e, person)) {
    const put = e.payers?.find((one) => one.participantId === person);
    return (
      <span className="expense-part">
        {put
          ? `Puso ${formatMoney(BigInt(put.amountMinor), e.currency)}`
          : "Pagó la cuenta"}
      </span>
    );
  }
  if (!e.splits.some((part) => part.participantId === person)) return null;
  const covers = e.covers ?? [];
  const cover = covers.find((one) => one.participantId === person);
  const paid = e.settled?.includes(person);
  const action = (undo: boolean) => (
    <button
      type="button"
      data-part={`${e.id}:${person}`}
      disabled={disabled}
      aria-label={
        undo
          ? `Deshacer: dejar de pagar por ${name(person)} en ${e.description}`
          : `Pagar por ${name(person)} en ${e.description}`
      }
      onClick={() => onChoose({ expense: e, person, undo })}
    >
      {undo ? "Deshacer" : `Pagar por ${name(person)}`}
    </button>
  );
  if (cover) {
    const mine = cover.byId === me;
    const who = mine ? "tú" : name(cover.byId);
    return (
      <span className="expense-part">
        <span>
          {cover.gift
            ? mine
              ? "Invitas tú"
              : `Invita ${who}`
            : mine
              ? "Pagas tú · te lo debe"
              : `Paga ${who} · ${person === me ? "se lo debes" : "se lo debe"}`}
        </span>
        {!mine || !e.settled ? null : paid ? (
          <span>Ya se liquidó: no se puede deshacer</span>
        ) : (
          action(true)
        )}
      </span>
    );
  }
  if (paid)
    return (
      <span className="expense-part">
        {person === me ? "Ya pagaste tu parte" : "Ya pagó su parte"}
      </span>
    );
  if (!payable(e, me).includes(person)) return null;
  return <span className="expense-part">{action(false)}</span>;
}

function Choice({
  gift,
  names,
  disabled,
  compact = false,
  onChange,
}: {
  gift: boolean;
  names: string[];
  disabled: boolean;
  compact?: boolean;
  onChange: (gift: boolean) => void;
}) {
  const many = names.length > 1;
  const who = names.length ? listed(names) : "esa persona";
  const options = [
    {
      value: false,
      title: many ? "Me lo deben" : "Me lo debe",
      text: `Pasa a tu saldo con ${who}`,
    },
    {
      value: true,
      title: "Yo invito",
      text: `${who} no te ${many ? "deberán estas partes. Cuentan" : "deberá esta parte. Cuenta"} como gasto tuyo`,
    },
  ];
  return (
    <fieldset className={`${styles.choice} ${compact ? styles.compact : ""}`}>
      <legend className="sr-only">¿Te lo debe o invitas?</legend>
      {options.map((option) => (
        <label key={option.title}>
          <input
            type="radio"
            name="pay-for-choice"
            checked={gift === option.value}
            disabled={disabled}
            onChange={() => onChange(option.value)}
          />
          <span>
            <strong>{option.title}</strong>
            <small>{option.text}</small>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/**
 * The balances each choice leaves, computed by the server with the operation
 * itself, and the button that saves exactly that.
 */
function useCoverage(
  csrfToken: string,
  parts: Part[],
  gift: boolean,
  undo: boolean,
  onDone: (result: { currency: Currency; amountMinor: string }) => void,
  onStale: (message: string) => void,
) {
  const request = JSON.stringify({ parts, undo, ...(undo ? {} : { gift }) });
  const [found, setFound] = useState<{ request: string; value: Preview }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** The same operation keeps its key, so that a retry never repeats it. */
  const key = useRef({ request: "", value: "" });
  const stale = useRef(onStale);
  useEffect(() => {
    stale.current = onStale;
  });
  const empty = !parts.length;
  useEffect(() => {
    if (empty) return;
    const controller = new AbortController();
    void spaceApi<{ preview: Preview }>(
      "?cover=" + encodeURIComponent(request),
      { signal: controller.signal },
    )
      .then(({ preview }) => {
        setFound({ request, value: preview });
        setError("");
      })
      .catch((cause) => {
        if (controller.signal.aborted) return;
        if (cause instanceof SpaceError && cause.code === "STALE_VERSION")
          stale.current("El gasto cambió. Revísalo e inténtalo de nuevo.");
        else
          setError(
            cause instanceof SpaceError
              ? cause.message
              : "No se pudo conectar. Inténtalo de nuevo.",
          );
      });
    return () => controller.abort();
  }, [request, empty]);
  async function save() {
    if (busy) return;
    if (key.current.request !== request)
      key.current = { request, value: crypto.randomUUID() };
    setBusy(true);
    setError("");
    try {
      onDone(
        await spaceCommand(csrfToken, key.current.value, {
          operation: "cover",
          ...JSON.parse(request),
        }),
      );
    } catch (cause) {
      if (cause instanceof SpaceError && cause.code === "STALE_VERSION")
        onStale("El gasto cambió. Revísalo e inténtalo de nuevo.");
      else
        setError(
          cause instanceof SpaceError && cause.status < 500
            ? cause.message
            : "No se confirmó el resultado. Reintenta: no se duplicará.",
        );
    } finally {
      setBusy(false);
    }
  }
  // While another choice loads, the last amounts stay but cannot be saved.
  return {
    preview: empty ? undefined : found?.value,
    ready: !empty && found?.request === request,
    error: empty ? "" : error,
    busy,
    save,
  };
}

function Balances({
  preview,
  names,
  ready,
}: {
  preview?: Preview;
  /** As they are called on the screen it was opened from. */
  names?: string[];
  ready: boolean;
}) {
  return (
    <section className={styles.preview} aria-busy={!ready} aria-live="polite">
      <h3>Así quedarán los saldos</h3>
      {preview ? (
        <ul>
          {preview.people.map((person, index) => (
            <li key={person.id}>
              <span>
                {(names?.length === preview.people.length
                  ? names[index]
                  : person.name) + " y tú"}
              </span>
              <span>
                <strong>
                  {balance(person.afterMinor, preview.balanceCurrency)}
                </strong>
                <small>
                  {person.beforeMinor === person.afterMinor
                    ? "no cambia"
                    : `antes: ${balance(person.beforeMinor, preview.balanceCurrency).replace(/^[LTS]/, (letter) => letter.toLowerCase())}`}
                </small>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p>Calculando…</p>
      )}
    </section>
  );
}

/** Pays one person's part of an expense, or stops doing it. */
export function PayForDialog({
  request: { expense, person, undo },
  csrfToken,
  name,
  onClose,
  onDone,
  onStale,
}: {
  request: PayRequest;
  csrfToken: string;
  name: (id: string) => string;
  onClose: () => void;
  onDone: (message: string) => void;
  onStale: (message: string) => void;
}) {
  const [gift, setGift] = useState(false);
  const who = name(person),
    payer = payerNames(expense, name);
  // Whoever manages the expense comes first, as in the answer.
  const receivers = [
    expense.payerId,
    ...paidBy(expense)
      .map((one) => one.participantId)
      .filter((id) => id !== expense.payerId),
  ];
  const invited =
    expense.covers?.find((cover) => cover.participantId === person)?.gift ??
    false;
  const amount = formatMoney(
    BigInt(
      expense.splits.find((part) => part.participantId === person)
        ?.amountMinor ?? "0",
    ),
    expense.currency,
  );
  const coverage = useCoverage(
    csrfToken,
    [{ expense: expense.id, person, version: expense.version }],
    gift,
    undo,
    () =>
      onDone(
        undo
          ? `Ya no pagas por ${who}: ${amount}`
          : gift
            ? `Invitas a ${who}: ${amount}`
            : `Pagarás por ${who}: ${amount}`,
      ),
    onStale,
  );
  const spending = undo
    ? invited
      ? `baja ${amount}`
      : "no cambia"
    : gift
      ? `sube ${amount}`
      : "no cambia";
  return (
    <SpaceModal
      title={undo ? `¿Dejar de pagar por ${who}?` : `Pagar por ${who}`}
      subtitle={`${expense.description} · ${amount}`}
      locked={coverage.busy}
      onClose={onClose}
    >
      <div className={styles.payFor}>
        {undo ? (
          <p>
            {who} volverá a deberle esta parte a {payer}.
          </p>
        ) : (
          <>
            <p>
              Tú le pagarás esta parte a {payer}. ¿Y {who}?
            </p>
            <Choice
              gift={gift}
              names={[who]}
              disabled={coverage.busy}
              onChange={setGift}
            />
          </>
        )}
        <Balances
          preview={coverage.preview}
          names={[...receivers.map(name), who]}
          ready={coverage.ready}
        />
        <p className={styles.caption}>
          {undo ? "" : `${who} ya no le deberá a ${payer} esta parte. `}
          Tu gasto del mes {spending}.
        </p>
        {coverage.error ? <p role="alert">{coverage.error}</p> : null}
        <button
          type="button"
          className={styles.primary}
          disabled={!coverage.ready || coverage.busy}
          onClick={() => void coverage.save()}
        >
          {undo ? `Dejar de pagar por ${who}` : `Pagar por ${who}`}
        </button>
        {undo ? (
          <button
            type="button"
            className={styles.secondary}
            disabled={coverage.busy}
            onClick={onClose}
          >
            Volver
          </button>
        ) : null}
      </div>
    </SpaceModal>
  );
}

/** From an expense, or from the balance with somebody: whose parts to pay. */
export function PayForPicker({
  person,
  expense,
  currency,
  options,
  csrfToken,
  onClose,
  onDone,
  onStale,
}: {
  /** Who paid, and will be paid. */
  person: string;
  /** The only expense to choose from, if it was opened from one. */
  expense?: string;
  currency: Currency;
  options: OwedPart[];
  csrfToken: string;
  onClose: () => void;
  onDone: (message: string) => void;
  onStale: (message: string) => void;
}) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [all, setAll] = useState(false);
  const [gift, setGift] = useState(false);
  const id = (part: Part) => `${part.expense}:${part.person}`;
  const picked = options.filter((part) => chosen.includes(id(part)));
  const names = [...new Set(picked.map((part) => part.name))];
  const who =
    names.length > 2 ? `${names.length} personas` : listed(names) || "";
  const coverage = useCoverage(
    csrfToken,
    picked.map(({ expense, person, version }) => ({
      expense,
      person,
      version,
    })),
    gift,
    false,
    (result) =>
      onDone(
        `${gift ? "Invitas a" : "Pagarás por"} ${who}: ${formatMoney(BigInt(result.amountMinor), result.currency)}`,
      ),
    onStale,
  );
  const rest = options.length - 3;
  const people = new Set(options.map((part) => part.person)).size;
  const more: ReactNode =
    rest > 0 ? (
      <button
        type="button"
        className={styles.link}
        aria-expanded={all}
        onClick={() => setAll(!all)}
      >
        {all
          ? "Ver menos"
          : people === options.length
            ? `Ver ${rest} ${rest === 1 ? "persona" : "personas"} más`
            : `Ver ${rest} más`}
      </button>
    ) : null;
  return (
    <SpaceModal
      title="¿Por quién pagas?"
      subtitle={
        expense
          ? `${expense} · Pagó ${person}`
          : `Le deben a ${person} en gastos que comparten contigo`
      }
      wide
      locked={coverage.busy}
      onClose={onClose}
    >
      <div className={styles.columns}>
        <div className={styles.payFor}>
          <div
            className={styles.choice}
            role="group"
            aria-label={
              expense
                ? "Personas de este gasto"
                : `Personas que le deben a ${person}`
            }
          >
            {options.map((part, index) => (
              <label
                key={id(part)}
                hidden={!all && index > 2 && !chosen.includes(id(part))}
              >
                <input
                  type="checkbox"
                  checked={chosen.includes(id(part))}
                  disabled={
                    coverage.busy ||
                    (chosen.length >= 30 && !chosen.includes(id(part)))
                  }
                  onChange={(event) =>
                    setChosen((current) =>
                      event.target.checked
                        ? [...current, id(part)]
                        : current.filter((one) => one !== id(part)),
                    )
                  }
                />
                <span>
                  {part.name}
                  {expense ? null : <small>{part.description}</small>}
                </span>
                <span className={styles.figure}>
                  {formatMoney(BigInt(part.amountMinor), currency)}
                </span>
              </label>
            ))}
          </div>
          {more}
        </div>
        <div className={styles.payFor}>
          <Choice
            gift={gift}
            names={names}
            disabled={coverage.busy}
            compact
            onChange={setGift}
          />
          {picked.length ? (
            <Balances
              preview={coverage.preview}
              names={
                expense
                  ? [person, ...picked.map((part) => part.name)]
                  : undefined
              }
              ready={coverage.ready}
            />
          ) : null}
          {coverage.error ? <p role="alert">{coverage.error}</p> : null}
          <button
            type="button"
            className={styles.primary}
            disabled={!coverage.ready || coverage.busy}
            onClick={() => void coverage.save()}
          >
            {who ? `Pagar por ${who}` : "Elige por quién pagas"}
          </button>
        </div>
      </div>
    </SpaceModal>
  );
}

/** A short notice that leaves by itself; the split keeps the result. */
export function PayForStatus({ message }: { message: string }) {
  return (
    <p role="status" className={message ? "pay-for-status" : "sr-only"}>
      {message}
    </p>
  );
}

/** Opens the dialog over a list of expenses and brings the list up to date. */
export function usePayFor({
  csrfToken,
  name,
  reload,
}: {
  csrfToken: string;
  name: (id: string) => string;
  reload: () => Promise<unknown>;
}) {
  const [picking, setPicking] = useState<{
    expense: ExpenseRecord;
    me: string;
  } | null>(null);
  const [request, setRequest] = useState<PayRequest | null>(null);
  const [message, setMessage] = useState("");
  const [changed, setChanged] = useState<{
    part: string | null;
    expense: string;
  }>();
  const opener = useRef<Element | null>(null);
  // The link that opened it was replaced by the opposite one.
  useEffect(() => {
    if (!changed) return;
    const seen = (selector: string) =>
      [...document.querySelectorAll<HTMLElement>(selector)].find(
        (button) => button.offsetParent,
      );
    (
      (changed.part && seen(`[data-part="${changed.part}"]`)) ||
      seen(`[data-pay="${changed.expense}"]`)
    )?.focus({ preventScroll: true });
  }, [changed]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), 7000);
    return () => clearTimeout(timer);
  }, [message]);
  function cancel(expense: string) {
    setRequest(null);
    setPicking(null);
    // Opened from a form that is gone, it goes back to its expense.
    // In the next frame: that form gives back the focus in an earlier one.
    const from = opener.current;
    requestAnimationFrame(() => {
      if (!from?.isConnected || from === document.body)
        setChanged({ part: null, expense });
    });
  }
  async function finish(text: string) {
    const expense = request?.expense.id ?? picking?.expense.id ?? "";
    const part = request && `${expense}:${request.person}`;
    setRequest(null);
    setPicking(null);
    setMessage(text);
    try {
      await reload();
    } finally {
      setChanged({ part, expense });
    }
  }
  return {
    choose: (value: PayRequest) => {
      setMessage("");
      opener.current = document.activeElement;
      setRequest(value);
    },
    pick: (expense: ExpenseRecord, me: string | null) => {
      setMessage("");
      opener.current = document.activeElement;
      if (me) setPicking({ expense, me });
    },
    view: (
      <>
        <PayForStatus message={message} />
        {picking ? (
          <PayForPicker
            person={payerNames(picking.expense, name)}
            expense={picking.expense.description}
            currency={picking.expense.currency}
            options={payable(picking.expense, picking.me)
              .map((id) => ({
                expense: picking.expense.id,
                version: picking.expense.version,
                person: id,
                name: name(id),
                description: picking.expense.description,
                spentOn: picking.expense.spentOn,
                amountMinor:
                  picking.expense.splits.find(
                    (part) => part.participantId === id,
                  )?.amountMinor ?? "0",
              }))
              .sort((a, b) =>
                a.name.localeCompare(b.name, "es", { numeric: true }),
              )}
            csrfToken={csrfToken}
            onClose={() => cancel(picking.expense.id)}
            onDone={(text) => void finish(text)}
            onStale={(text) => void finish(text)}
          />
        ) : null}
        {request ? (
          <PayForDialog
            key={`${request.expense.id}:${request.person}`}
            request={request}
            csrfToken={csrfToken}
            name={name}
            onClose={() => cancel(request.expense.id)}
            onDone={(text) => void finish(text)}
            onStale={(text) => void finish(text)}
          />
        ) : null}
      </>
    ),
  };
}
