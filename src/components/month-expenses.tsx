"use client";
import { PlaceNote, searchable } from "./expense-details";
import {
  CaretDoubleDownIcon,
  CaretDoubleUpIcon,
  CaretDownIcon,
  CaretRightIcon,
  FunnelIcon,
} from "@phosphor-icons/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useRef, useState } from "react";
import {
  formatMoney,
  isIndividual,
  shareOf,
  type Currency,
} from "@/domain/money";
import { paidBy, payerNames } from "@/domain/payers";
import type { ExpenseRecord } from "@/server/expense-repository";
import { SavedItems } from "./expense-items";
import { anyDate, DateRangeFields, inRange } from "./date-range";
import MonthSelect from "./month-select";
import { MovedNote, useMove } from "./move-expenses";
import { PartNote, PayButton, PayingNote, usePayFor } from "./pay-for";
import SplitLink, { invitable, useOpenSplits } from "./split-link";
import { currentMonth, spaceApi, SpaceError } from "./space-client";
import { useTripNavigation } from "./trip-navigation";
import styles from "./users.module.css";

type MonthExpense = ExpenseRecord & {
  spaceId: string;
  spaceName: string;
  /** The user, as this space knows them. */
  me: string;
  /** Whoever pays or shares it, by id. */
  names: Record<string, string>;
  canEdit: boolean;
};
const currencies = ["PEN", "USD"] as const;
const plain = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("es");
const day = (value: string) => value.split("-").reverse().join("/");
const share = (e: MonthExpense) => shareOf(e, e.me);

function monthEnd(month: string) {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
}

/** Everything the user took part in during a month, whatever its space. */
export default function MonthExpenses({ initial }: { initial?: string }) {
  const [month, setMonth] = useState(initial ?? currentMonth);
  const [expenses, setExpenses] = useState<MonthExpense[] | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [search, setSearch] = useState("");
  const [space, setSpace] = useState("");
  const [payer, setPayer] = useState("");
  const [dates, setDates] = useState(anyDate);
  const [money, setMoney] = useState("");
  const [csrfToken, setCsrfToken] = useState("");
  const latest = useRef(month);
  /** Changes when something is entered from the header. */
  const revision = useTripNavigation()?.revision;
  const read = (value: string, signal?: AbortSignal) =>
    spaceApi<{ expenses: MonthExpense[]; csrfToken: string }>(
      "?detail=" + value,
      { signal },
    );
  const openSplits = useOpenSplits(expenses);
  const router = useRouter();
  const shared = {
    csrfToken,
    name: (id: string) =>
      expenses?.find((e) => e.names[id])?.names[id] ?? "Participante",
    reload: async () => {
      const data = await read(month);
      if (latest.current === month) setExpenses(data.expenses);
    },
  };
  const payFor = usePayFor(shared);
  const move = useMove({
    ...shared,
    focus: "month-title",
    onSplit: (expense) => {
      const space = expenses?.find((e) => e.id === expense.id)?.spaceId;
      if (space) router.push(`/espacios/${space}?editar=${expense.id}`);
    },
  });
  useEffect(() => {
    latest.current = month;
    const controller = new AbortController();
    void read(month, controller.signal)
      .then((data) => {
        setExpenses(data.expenses);
        setCsrfToken(data.csrfToken);
      })
      .catch((cause) => {
        if (controller.signal.aborted) return;
        if (cause instanceof SpaceError && cause.status === 401)
          window.location.replace("/entrar");
        else
          setError(
            cause instanceof SpaceError
              ? cause.message
              : "No se pudo conectar. Inténtalo de nuevo.",
          );
      });
    return () => controller.abort();
  }, [month, revision]);
  function change(value: string) {
    setMonth(value);
    setExpenses(null);
    setError("");
    setSpace("");
    setPayer("");
    setDates(anyDate);
    setMoney("");
    window.history.replaceState(null, "", `/detalle?mes=${value}`);
  }
  const all = expenses ?? [];
  const spaces = new Map(all.map((e) => [e.spaceId, e.spaceName]));
  const payers = [
    ...new Set(
      all.flatMap((e) => paidBy(e).map((one) => e.names[one.participantId])),
    ),
  ].sort((a, b) => a.localeCompare(b, "es"));
  const shown = all.filter(
    (e) =>
      plain(searchable(e)).includes(plain(search.trim())) &&
      (!space || e.spaceId === space) &&
      (!payer ||
        paidBy(e).some((one) => e.names[one.participantId] === payer)) &&
      inRange(e.spentOn, dates) &&
      (!money || e.currency === money),
  );
  const filters = [search, space, payer, dates.from || dates.to, money].filter(
    Boolean,
  ).length;
  const divided = shown.filter((e) => !isIndividual(e));
  const allOpen = divided.length > 0 && divided.every((e) => open.has(e.id));
  function toggle(list: MonthExpense[], show: boolean) {
    setOpen((current) => {
      const next = new Set(current);
      for (const { id } of list)
        if (show) next.add(id);
        else next.delete(id);
      return next;
    });
  }
  const total = (currency: Currency) =>
    shown.reduce(
      (sum, e) => (e.currency === currency ? sum + share(e) : sum),
      0n,
    );
  const toggler = (e: MonthExpense, view: "desktop" | "mobile") => {
    const visible = open.has(e.id);
    const Icon = visible ? CaretDownIcon : CaretRightIcon;
    return (
      <button
        type="button"
        className="expense-reparto-toggle"
        aria-label={`${visible ? "Ocultar" : "Mostrar"} reparto de ${e.description}`}
        aria-expanded={visible}
        aria-controls={`month-reparto-${view}-${e.id}`}
        onClick={() => toggle([e], !visible)}
      >
        <Icon size={18} aria-hidden="true" />
        {view === "mobile" ? (
          <span>{visible ? "Ocultar reparto" : "Mostrar reparto"}</span>
        ) : null}
      </button>
    );
  };
  const reparto = (e: MonthExpense) => {
    return (
      <>
        <h4>Reparto · {e.currency}</h4>
        <dl aria-label={`Reparto de ${e.description}`}>
          {[...e.splits]
            .sort(
              (a, b) =>
                Number(b.participantId === e.me) -
                  Number(a.participantId === e.me) ||
                e.names[a.participantId].localeCompare(
                  e.names[b.participantId],
                  "es",
                  { numeric: true },
                ),
            )
            .map((part) => (
              <div
                key={part.participantId}
                data-self={part.participantId === e.me}
              >
                <dt>
                  {e.names[part.participantId]}
                  {part.participantId === e.me ? (
                    <span className="sr-only"> (tú)</span>
                  ) : null}
                  <PartNote
                    expense={e}
                    person={part.participantId}
                    me={e.me}
                    name={(id) => e.names[id] ?? "Participante"}
                    onChoose={payFor.choose}
                  />
                </dt>
                <dd>{formatMoney(BigInt(part.amountMinor), e.currency)}</dd>
              </div>
            ))}
        </dl>
        <SavedItems expense={e} name={(id) => e.names[id]} />
      </>
    );
  };
  /** Without a split to unfold, the items go with the expense. */
  const ownItems = (e: MonthExpense) =>
    isIndividual(e) ? (
      <div className="expense-own-items">
        <SavedItems expense={e} name={(id) => e.names[id]} />
      </div>
    ) : null;
  const paying = (e: MonthExpense) => (
    <PayingNote
      expense={e}
      me={e.me}
      name={(id) => e.names[id] ?? "Participante"}
      onUndo={payFor.choose}
    />
  );
  // The space keeps its own rules, so it is changed there.
  const actions = (e: MonthExpense) => (
    <div className="actions">
      {openSplits[e.id] && e.payerId === e.me ? (
        <SplitLink expense={e} split={openSplits[e.id]} />
      ) : e.canEdit ? (
        <>
          <Link
            href={`/espacios/${e.spaceId}?editar=${e.id}`}
            aria-label={`Editar ${e.description}`}
          >
            Editar
          </Link>
          <Link
            href={`/espacios/${e.spaceId}?anular=${e.id}`}
            aria-label={`Anular ${e.description}`}
          >
            Anular
          </Link>
          <button
            type="button"
            aria-label={`Mover ${e.description}`}
            onClick={() =>
              move.choose({
                expenses: [e],
                from: e.spaceName,
                balances: `/espacios/${e.ledgerId ?? e.spaceId}/pagos`,
              })
            }
          >
            Mover
          </button>
          {invitable(e, e.me) ? <SplitLink expense={e} /> : null}
        </>
      ) : null}
      <Link
        href={`/espacios/${e.spaceId}`}
        aria-label={`Abrir ${e.spaceName}, donde está ${e.description}`}
      >
        Abrir espacio
      </Link>
      <PayButton
        expense={e}
        me={e.me}
        onPick={(expense) => payFor.pick(expense, e.me)}
      />
    </div>
  );
  return (
    <main className="expense-list-page">
      <nav aria-label="Ubicación" className={styles.crumbs}>
        <Link href="/">Inicio</Link> <span aria-hidden="true">›</span>{" "}
        <span aria-current="page">Detalle de gastos</span>
      </nav>
      {payFor.view}
      {move.view}
      <section
        className="settlement home-movements"
        aria-labelledby="month-title"
      >
        <div className="expense-list-heading">
          <h1 id="month-title" className="month-title" tabIndex={-1}>
            Detalle de gastos
          </h1>
          <span className="expense-list-count">
            {shown.length} {shown.length === 1 ? "gasto" : "gastos"}
          </span>
          <button
            type="button"
            className="expense-repartos-all"
            hidden={!divided.length && !!shown.length}
            disabled={!shown.length}
            onClick={() => toggle(shown, !allOpen)}
          >
            {allOpen ? (
              <CaretDoubleUpIcon size={20} aria-hidden="true" />
            ) : (
              <CaretDoubleDownIcon size={20} aria-hidden="true" />
            )}
            {allOpen ? "Ocultar repartos" : "Mostrar repartos"}
          </button>
        </div>
        <details className="home-filter-panel">
          <summary aria-label="Buscar y filtrar" title="Buscar y filtrar">
            <FunnelIcon size={21} aria-hidden="true" />
            {filters ? (
              <span className="home-filter-count">
                <span className="sr-only">Filtros activos: </span>
                {filters}
              </span>
            ) : null}
          </summary>
          <div className="filters">
            <label>
              <span className="sr-only">Buscar</span>
              <input
                placeholder="Buscar por nombre o lugar"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <label>
              Espacio
              <select
                aria-label="Espacio"
                value={space}
                onChange={(event) => setSpace(event.target.value)}
              >
                <option value="">Todos</option>
                {[...spaces].map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Pagador
              <select
                aria-label="Pagador"
                value={payer}
                onChange={(event) => setPayer(event.target.value)}
              >
                <option value="">Todos</option>
                {payers.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
            <label>
              Moneda
              <select
                aria-label="Moneda"
                value={money}
                onChange={(event) => setMoney(event.target.value)}
              >
                <option value="">Todas</option>
                <option value="PEN">Soles (S/)</option>
                <option value="USD">Dólares (US$)</option>
              </select>
            </label>
            <DateRangeFields
              value={dates}
              min={`${month}-01`}
              max={monthEnd(month)}
              onChange={setDates}
            />
          </div>
        </details>
        <div className="month-choice">
          <MonthSelect value={month} onChange={change} />
        </div>
        {error ? (
          <p role="alert">{error}</p>
        ) : !expenses ? (
          <p role="status">Cargando gastos…</p>
        ) : !all.length ? (
          <p>Sin gastos en este mes.</p>
        ) : !shown.length ? (
          <p>No hay gastos con estos filtros.</p>
        ) : (
          <>
            <div
              className="expense-table-wrap"
              role="region"
              aria-label="Tabla de gastos"
              tabIndex={0}
            >
              <table className="expense-table">
                <thead>
                  <tr>
                    {divided.length ? (
                      <th scope="col" className="expense-reparto-column">
                        Reparto
                      </th>
                    ) : null}
                    <th scope="col">Nombre</th>
                    <th scope="col">Fecha</th>
                    <th scope="col">Espacio</th>
                    <th scope="col">Pagado por</th>
                    <th scope="col" className="expense-money">
                      Tu parte
                    </th>
                    <th scope="col" className="expense-money">
                      Total
                    </th>
                    <th scope="col">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((e) => (
                    <Fragment key={e.id}>
                      <tr>
                        {divided.length ? (
                          <td className="expense-reparto-column">
                            {isIndividual(e) ? null : toggler(e, "desktop")}
                          </td>
                        ) : null}
                        <th scope="row">
                          <h3>{e.description}</h3>
                          <PlaceNote expense={e} />
                          <MovedNote expense={e} />
                          {paying(e)}
                          {ownItems(e)}
                        </th>
                        <td className="expense-date">
                          <time dateTime={e.spentOn}>{day(e.spentOn)}</time>
                        </td>
                        <td>{e.spaceName}</td>
                        <td>{payerNames(e, (id) => e.names[id])}</td>
                        <td className="expense-money">
                          <strong>{formatMoney(share(e), e.currency)}</strong>
                        </td>
                        <td className="expense-money">
                          {formatMoney(BigInt(e.amountMinor), e.currency)}
                        </td>
                        <td>{actions(e)}</td>
                      </tr>
                      {isIndividual(e) ? null : (
                        <tr
                          id={`month-reparto-desktop-${e.id}`}
                          className="expense-reparto-row"
                          hidden={!open.has(e.id)}
                        >
                          <td colSpan={8}>
                            <div className="expense-reparto-mobile">
                              {reparto(e)}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="expense-mobile">
              {shown.map((e) => (
                <article className="expense-card" key={e.id}>
                  <div>
                    <h3>{e.description}</h3>
                    <PlaceNote expense={e} />
                    <p>
                      <time dateTime={e.spentOn}>{day(e.spentOn)}</time> ·{" "}
                      {e.payers?.length ? "Pagaron" : "Pagó"}{" "}
                      {payerNames(e, (id) => e.names[id])} · {e.spaceName}
                    </p>
                    <strong>
                      {isIndividual(e) ? "" : "Tu parte "}
                      {formatMoney(share(e), e.currency)}
                    </strong>
                    {e.splits.length > 1 ? (
                      <p>
                        Total {formatMoney(BigInt(e.amountMinor), e.currency)}
                      </p>
                    ) : null}
                    <MovedNote expense={e} />
                    {paying(e)}
                    {ownItems(e)}
                  </div>
                  {isIndividual(e) ? null : (
                    <>
                      {toggler(e, "mobile")}
                      <div
                        id={`month-reparto-mobile-${e.id}`}
                        className="expense-reparto-mobile"
                        hidden={!open.has(e.id)}
                      >
                        {reparto(e)}
                      </div>
                    </>
                  )}
                  {actions(e)}
                </article>
              ))}
            </div>
            <section
              className="home-trip-totals"
              aria-label="Total de tus gastos"
            >
              <h2>
                {filters ? "Tu gasto con estos filtros" : "Tu gasto del mes"}
              </h2>
              <div>
                {currencies
                  .filter((currency) => !money || currency === money)
                  .map((currency) => (
                    <p key={currency}>
                      <span>{currency}</span>
                      <strong>{formatMoney(total(currency), currency)}</strong>
                    </p>
                  ))}
              </div>
            </section>
          </>
        )}
      </section>
    </main>
  );
}
