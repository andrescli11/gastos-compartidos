"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { formatMoney } from "@/domain/money";
import type { ExpenseRecord } from "@/server/expense-repository";
import type { MovedBalance } from "@/server/move-preview";
import { balance, listed } from "./pay-for";
import { spaceApi, spaceCommand, SpaceError } from "./space-client";
import { SpaceImage } from "./space-image";
import SpaceModal from "./space-modal";
import styles from "./spaces-home.module.css";

type Destination = {
  id: string;
  name: string;
  kind: "personal" | "shared";
  balanceType: "pair" | "group";
  image: string | null;
  members: number;
  missing: { id: string; name: string; canAdd: boolean; expenses: string[] }[];
  /** Expenses that cannot be recorded there for whoever paid them. */
  payer: string[];
  /** Somebody pays for another in them, which a netted space does not have. */
  covers: string[];
};
type Options = { settled: string[]; spaces: Destination[] };
type Request = {
  /** The part each operation can answer, whatever else is on the screen. */
  expenses: ExpenseRecord[];
  from: string;
  /** Where its balances are seen. */
  balances: string;
};
type Way = "add" | "leave";

const failure = (cause: unknown) =>
  cause instanceof SpaceError && cause.status < 500
    ? cause.message
    : "No se pudo conectar. Inténtalo de nuevo.";
const people = (names: string[]) =>
  names.length > 3 ? `${names.length} personas` : listed(names);
const count = (amount: number, one: string, many: string) =>
  `${amount} ${amount === 1 ? one : many}`;
const day = (value: string) => value.split("-").reverse().join("/");
const total = (expenses: ExpenseRecord[]) =>
  (["PEN", "USD"] as const)
    .filter((currency) => expenses.some((e) => e.currency === currency))
    .map((currency) =>
      formatMoney(
        expenses.reduce(
          (sum, e) =>
            e.currency === currency ? sum + BigInt(e.amountMinor) : sum,
          0n,
        ),
        currency,
      ),
    )
    .join(" + ");
export const selectionTotal = total;

/** Under a moved expense: who brought it and from where. */
export function MovedNote({ expense: { moved } }: { expense: ExpenseRecord }) {
  if (!moved) return null;
  return (
    <span className="expense-moved">
      {moved.mine ? "Lo moviste" : `${moved.by} lo movió`} desde{" "}
      {moved.from ?? "otro espacio"} el {day(moved.on)}
    </span>
  );
}

function Settled({
  request: { expenses, balances },
  name,
  onClose,
}: {
  request: Request;
  name: (id: string) => string;
  onClose: () => void;
}) {
  const [expense] = expenses;
  const who = (expense.settled ?? [])
    .filter((id) => id !== expense.payerId)
    .map(name);
  return (
    <SpaceModal
      title="Todavía no se puede mover"
      subtitle={`${expense.description} · ${total(expenses)}`}
      onClose={onClose}
    >
      <div className={styles.payFor}>
        <p>
          {who.length
            ? `Ya se liquidó la parte de ${people(who)}.`
            : "Ya se liquidó una parte de este gasto."}{" "}
          Si lo mueves, ese pago se quedaría sin su gasto.
        </p>
        <p>
          Si la liquidación se registró en este espacio, puedes revertirla en
          Saldos y después mover el gasto. Si se hizo desde Inicio, el gasto se
          queda aquí.
        </p>
        <Link className={styles.action} href={balances}>
          Ver saldos
        </Link>
        <button type="button" className={styles.secondary} onClick={onClose}>
          Volver
        </button>
      </div>
    </SpaceModal>
  );
}

/** Moves one or several expenses, solving first whatever stops them. */
export function MoveDialog({
  request,
  csrfToken,
  name,
  onClose,
  onDone,
  onStale,
  onSplit,
}: {
  request: Request;
  csrfToken: string;
  name: (id: string) => string;
  onClose: () => void;
  onDone: (message: string, space: string) => void;
  onStale: (message: string) => void;
  onSplit: (expense: ExpenseRecord) => void;
}) {
  const { expenses, from } = request;
  const single = expenses.length === 1;
  const [options, setOptions] = useState<Options>();
  const [chosen, setChosen] = useState("");
  const [asked, setAsked] = useState<Way>("add");
  const [found, setFound] = useState<{
    request: string;
    people: MovedBalance[];
  }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** The same operation keeps its key, so that a retry never repeats it. */
  const key = useRef({ request: "", value: "" });
  const stale = useRef(onStale);
  useEffect(() => {
    stale.current = onStale;
  });
  const ids = expenses.map((e) => e.id).join(",");
  const paid = single && !!expenses[0].settled?.length;
  useEffect(() => {
    if (paid) return;
    const controller = new AbortController();
    void spaceApi<{ options: Options }>("?movable=" + ids, {
      signal: controller.signal,
    })
      .then((data) => setOptions(data.options))
      .catch((cause) => {
        if (controller.signal.aborted) return;
        if (cause instanceof SpaceError && cause.status === 403)
          stale.current("El gasto cambió. Revísalo e inténtalo de nuevo.");
        else setError(failure(cause));
      });
    return () => controller.abort();
  }, [ids, paid]);

  const stuck = (space: Destination) =>
    new Set([...(options?.settled ?? []), ...space.payer, ...space.covers]);
  const spaces = options?.spaces ?? [];
  // The one with fewest obstacles comes chosen, and where debts stay the same.
  const obstacles = (space: Destination) => [
    stuck(space).size,
    space.missing.length,
    space.balanceType === "group" ? 1 : 0,
  ];
  const target =
    spaces.find((space) => space.id === chosen) ??
    [...spaces].sort((a, b) => {
      const others = obstacles(b);
      return obstacles(a).reduce(
        (order, value, index) => order || value - others[index],
        0,
      );
    })[0];
  const held = target ? stuck(target) : new Set<string>();
  const missing =
    target?.missing.filter((one) => one.expenses.some((id) => !held.has(id))) ??
    [];
  const canAdd = missing.every((one) => one.canAdd);
  const way: Way = canAdd ? asked : "leave";
  const without = new Set(missing.flatMap((one) => one.expenses));
  const adding = way === "add" ? missing : [];
  const going = expenses.filter(
    (e) => !held.has(e.id) && (way === "add" || !without.has(e.id)),
  );
  const staying = expenses.filter((e) => !going.includes(e));
  const ready = !!target && going.length > 0;
  const body = ready
    ? JSON.stringify({
        parts: going.map(({ id, version }) => ({ expense: id, version })),
        target: target.id,
        add: adding.map((one) => one.id),
      })
    : "";
  useEffect(() => {
    if (!body) return;
    const controller = new AbortController();
    void spaceApi<{ people: MovedBalance[] }>(
      "?move=" + encodeURIComponent(body),
      { signal: controller.signal },
    )
      .then((data) => {
        setFound({ request: body, people: data.people });
        setError("");
      })
      .catch((cause) => {
        if (controller.signal.aborted) return;
        if (cause instanceof SpaceError && cause.code === "STALE_VERSION")
          stale.current("El gasto cambió. Revísalo e inténtalo de nuevo.");
        else setError(failure(cause));
      });
    return () => controller.abort();
  }, [body]);

  if (paid || (single && options?.settled.length))
    return <Settled request={request} name={name} onClose={onClose} />;

  async function save() {
    if (busy || !target) return;
    if (key.current.request !== body)
      key.current = { request: body, value: crypto.randomUUID() };
    setBusy(true);
    setError("");
    try {
      await spaceCommand(csrfToken, key.current.value, {
        operation: "move",
        ...JSON.parse(body),
      });
      onDone(
        going.length === 1
          ? `${going[0].description} se movió a ${target.name}`
          : `${going.length} gastos se movieron a ${target.name}`,
        target.id,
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
  function choose(id: string) {
    setChosen(id);
    setAsked("add");
    setError("");
  }
  const why = (space: Destination, id: string) =>
    options?.settled.includes(id)
      ? "ya se liquidó una parte"
      : space.payer.includes(id)
        ? "allí no puedes registrar lo que pagó otra persona"
        : "alguien paga por otra persona y allí todo se compensa";
  const title = single
    ? "Mover a otro espacio"
    : `Mover ${expenses.length} gastos`;
  const subtitle = single
    ? `${expenses[0].description} · ${total(expenses)}`
    : `${total(expenses)} en total`;
  const lacks = (space: Destination) =>
    space.missing.length
      ? `${space.missing.length === 1 ? "Falta" : "Faltan"} ${people(space.missing.map((one) => one.name))}`
      : "";
  const about = (space: Destination) =>
    space.kind === "personal"
      ? "Cada quien ve solo sus gastos"
      : count(space.members, "persona", "personas") +
        (space.balanceType === "group" ? " · consolidado" : "");
  const who = people(missing.map((one) => one.name));
  const affected = expenses.filter((e) => without.has(e.id) && !held.has(e.id));
  const alone = going.every((e) =>
    e.splits.every((part) => part.participantId === e.payerId),
  );
  const current = found?.request === body ? found.people : undefined;

  return (
    <SpaceModal
      title={title}
      subtitle={subtitle}
      wide={!single}
      locked={busy}
      onClose={onClose}
    >
      {!options ? (
        error ? (
          <p role="alert">{error}</p>
        ) : (
          <p role="status">Buscando tus espacios…</p>
        )
      ) : !target ? (
        <p>
          No tienes otro espacio. Crea uno desde Inicio y vuelve a intentarlo.
        </p>
      ) : (
        <div className={single ? undefined : styles.columns}>
          <div className={styles.payFor}>
            <fieldset
              className={`${styles.choice} ${styles.destinations} ${single ? "" : styles.many}`}
            >
              <legend className="sr-only">Espacio de destino</legend>
              {spaces.map((space) => (
                <label key={space.id}>
                  <input
                    type="radio"
                    name="move-target"
                    checked={space.id === target.id}
                    disabled={busy}
                    onChange={() => choose(space.id)}
                  />
                  <SpaceImage space={space} className={styles.initial} />
                  <span>
                    <strong>{space.name}</strong>
                    <small>{about(space)}</small>
                    {lacks(space) ? (
                      <small className={styles.lacks}>{lacks(space)}</small>
                    ) : null}
                  </span>
                </label>
              ))}
            </fieldset>
            {single ? null : (
              <label className={styles.pick}>
                Espacio de destino
                <select
                  value={target.id}
                  disabled={busy}
                  onChange={(event) => choose(event.target.value)}
                >
                  {spaces.map((space) => (
                    <option key={space.id} value={space.id}>
                      {space.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className={styles.payFor}>
            {single ? null : (
              <ul className={styles.going} aria-label="Gastos que se mueven">
                {going.map((e) => (
                  <li key={e.id}>
                    <span>{e.description}</span>
                    <span>
                      {formatMoney(BigInt(e.amountMinor), e.currency)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {held.size ? (
              <div className={styles.warning}>
                {single ? (
                  target.payer.includes(expenses[0].id) ? (
                    <p>
                      Solo {name(expenses[0].payerId)} puede registrar en{" "}
                      {target.name} lo que pagó.
                    </p>
                  ) : (
                    <p>
                      En {target.name} las deudas se compensan entre todos.
                      Antes de mover este gasto, hay que deshacer que alguien
                      paga por otra persona.
                    </p>
                  )
                ) : (
                  <>
                    <p>
                      <strong>Se quedan en {from}:</strong>
                    </p>
                    <ul>
                      {expenses
                        .filter((e) => held.has(e.id))
                        .map((e) => (
                          <li key={e.id}>
                            {e.description}: {why(target, e.id)}
                          </li>
                        ))}
                    </ul>
                  </>
                )}
              </div>
            ) : null}
            {missing.length ? (
              <>
                <p className={styles.warning}>
                  <strong>
                    {who} no {missing.length === 1 ? "está" : "están"} en{" "}
                    {target.name}.
                  </strong>{" "}
                  {single
                    ? canAdd
                      ? "Para mover el gasto, elige qué hacer:"
                      : target.kind === "personal"
                        ? "Para mover el gasto, cambia el reparto o agrega a esa persona a tus contactos."
                        : "No puedes agregar a esa persona, así que primero hay que cambiar el reparto."
                    : `${missing.length === 1 ? "Participa" : "Participan"} en ${people(affected.map((e) => e.description))}.`}
                </p>
                {canAdd ? (
                  <fieldset className={styles.choice}>
                    <legend className="sr-only">Qué hacer con {who}</legend>
                    <label>
                      <input
                        type="radio"
                        name="move-missing"
                        checked={way === "add"}
                        disabled={busy}
                        onChange={() => setAsked("add")}
                      />
                      <span>
                        <strong>Agregar a {who} al espacio</strong>
                        <small>
                          {missing.length === 1 ? "Verá" : "Verán"} todos los
                          gastos de {target.name}
                        </small>
                      </span>
                    </label>
                    <label>
                      <input
                        type="radio"
                        name="move-missing"
                        checked={way === "leave"}
                        disabled={busy}
                        onChange={() => setAsked("leave")}
                      />
                      <span>
                        <strong>
                          {single
                            ? "Cambiar el reparto"
                            : `Dejar ${affected.length > 2 ? `esos ${affected.length} gastos` : listed(affected.map((e) => e.description))} en ${from}`}
                        </strong>
                        <small>
                          {single
                            ? "Corriges quiénes participan y después lo mueves"
                            : going.length || way === "add"
                              ? `Se ${expenses.length - held.size - affected.length === 1 ? "mueve" : "mueven"} solo ${count(expenses.length - held.size - affected.length, "gasto", "gastos")}`
                              : "No quedaría nada por mover"}
                        </small>
                      </span>
                    </label>
                  </fieldset>
                ) : null}
              </>
            ) : null}
            {ready ? (
              <Result
                rows={current}
                target={target}
                alone={alone}
                more={adding.length}
                failed={!!error}
              />
            ) : null}
            {error ? <p role="alert">{error}</p> : null}
            {single && missing.length && way === "leave" && !held.size ? (
              <button
                type="button"
                className={styles.primary}
                onClick={() => onSplit(expenses[0])}
              >
                Cambiar el reparto
              </button>
            ) : single && staying.length ? null : (
              <button
                type="button"
                className={styles.primary}
                disabled={!ready || !current || busy}
                onClick={() => void save()}
              >
                {adding.length ? `Agregar a ${who} y mover` : "Mover"}
                {single
                  ? adding.length
                    ? ""
                    : ` a ${target.name}`
                  : ` ${count(going.length, "gasto", "gastos")}`}
              </button>
            )}
          </div>
        </div>
      )}
    </SpaceModal>
  );
}

/** What it leaves, as the server computed it with the operation itself. */
function Result({
  rows,
  target,
  alone,
  more,
  failed,
}: {
  rows?: MovedBalance[];
  target: Destination;
  alone: boolean;
  more: number;
  failed: boolean;
}) {
  const seen =
    target.kind === "personal"
      ? ""
      : ` Lo ${target.members + more === 1 ? "verá solo quien está" : "verán todos"} en ${target.name}.`;
  return (
    <section className={styles.preview} aria-live="polite" aria-busy={!rows}>
      {!rows ? (
        failed ? null : (
          <p>Calculando…</p>
        )
      ) : rows.length ? (
        <>
          <p>
            {target.balanceType === "group"
              ? `En ${target.name} las deudas se compensan entre todos. Por eso cambia a quién le toca pagar.`
              : "Cambia a quién le toca pagar."}
          </p>
          <h3>Así quedarán los saldos</h3>
          <ul>
            {rows.map((row) => (
              <li key={row.id + row.currency}>
                <span>{row.name} y tú</span>
                <span>
                  <strong>{balance(row.afterMinor, row.currency)}</strong>
                  <small>{`antes: ${balance(row.beforeMinor, row.currency).replace(/^[LTS]/, (letter) => letter.toLowerCase())}`}</small>
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className={styles.same}>
          {alone
            ? "Nadie te deberá nada por esto."
            : "Lo que debe cada uno no cambia: solo cambia de espacio."}
          {seen}
        </p>
      )}
    </section>
  );
}

/** Opens the dialog over a list and says where the expenses went. */
export function useMove({
  csrfToken,
  name,
  reload,
  onSplit,
  focus,
}: {
  csrfToken: string;
  name: (id: string) => string;
  reload: () => Promise<void>;
  onSplit: (expense: ExpenseRecord) => void;
  /** Where the reader continues, as the expense is no longer there. */
  focus: string;
}) {
  const [request, setRequest] = useState<Request | null>(null);
  const [result, setResult] = useState<{ text: string; space?: string }>();
  async function finish(text: string, space?: string) {
    setRequest(null);
    setResult({ text, space });
    try {
      await reload();
    } finally {
      requestAnimationFrame(() =>
        document.getElementById(focus)?.focus({ preventScroll: true }),
      );
    }
  }
  return {
    choose: (value: Request) => {
      setResult(undefined);
      setRequest(value);
    },
    clear: () => setResult(undefined),
    view: (
      <>
        <div className={result ? "move-status" : "sr-only"}>
          <p role="status">{result?.text}</p>
          {result?.space ? (
            <Link href={`/espacios/${result.space}`}>Ver</Link>
          ) : null}
          {result ? (
            <button
              type="button"
              aria-label="Cerrar aviso"
              onClick={() => {
                setResult(undefined);
                document.getElementById(focus)?.focus({ preventScroll: true });
              }}
            >
              ×
            </button>
          ) : null}
        </div>
        {request ? (
          <MoveDialog
            request={request}
            csrfToken={csrfToken}
            name={name}
            onClose={() => setRequest(null)}
            onDone={(text, space) => void finish(text, space)}
            onStale={(text) => void finish(text)}
            onSplit={(expense) => {
              setRequest(null);
              onSplit(expense);
            }}
          />
        ) : null}
      </>
    ),
  };
}
