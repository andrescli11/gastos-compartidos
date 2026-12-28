"use client";

import Link from "next/link";
import { PlusIcon, PushPinIcon } from "@phosphor-icons/react";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { formatMoney, type Currency } from "@/domain/money";
import {
  forgetPending,
  recoverPending,
  rememberPending,
  type PendingOperation,
} from "@/domain/pending-operation";
import AccountControls from "./account-controls";
import { BalanceTypeChoice } from "./balance-type";
import ContactPicker, { type Choice } from "./contact-picker";
import { message as reason, usersApi } from "./users-client";
import { reduceImage, SpaceImage } from "./space-image";
import { currentMonth } from "./space-client";
import ExpenseWindow from "./expense-window";
import ImportWorkspace, { type EntryCarry } from "./import-workspace";
import { TripNavigation, useNavigationGuards } from "./trip-navigation";
import styles from "./spaces-home.module.css";

/** What each member may do is decided by PostgreSQL. */
export type BalanceType = "pair" | "group";
/** Both sides apart: they are debts with different people. */
function balanceTotals(balances: Balance[]) {
  return [
    { label: "Te deben hoy", sign: 1n },
    { label: "Debes hoy", sign: -1n },
  ].flatMap(({ label, sign }) => {
    const totals = currencies.flatMap((currency): [Currency, bigint][] => {
      const total = balances
        .map((balance) => BigInt(balance[currency]) * sign)
        .filter((amount) => amount > 0n)
        .reduce((sum, amount) => sum + amount, 0n);
      return total ? [[currency, total]] : [];
    });
    return totals.length ? [{ label, totals }] : [];
  });
}
/** A space opens on its balances; Personal has none. */
const spacePath = (space: { id: string; kind: "personal" | "shared" }) =>
  `/espacios/${space.id}${space.kind === "shared" ? "/pagos" : ""}`;
export type SpaceRole = "creator" | "organizer" | "participant";
export type Space = {
  id: string;
  name: string;
  kind: "personal" | "shared";
  /** The private ledger of one-off expenses: not listed as a space. */
  loose?: boolean;
  owner: boolean;
  role: SpaceRole;
  /** «group» nets everything; its balances are the resulting transfers. */
  balanceType?: BalanceType;
  /** Version of the current image. */
  image?: string | null;
  /** Chosen by this user to go first and stay visible. */
  pinned?: boolean;
};
type Expense = {
  id: string;
  spaceId: string;
  spaceName: string;
  description: string;
  date: string;
  currency: Currency;
  amountMinor: string;
  shareMinor: string;
};
type Balance = {
  id: string;
  name: string;
  PEN: string;
  USD: string;
  /** The creditor or debtor has no access and was created by this user. */
  managed?: boolean;
  /** The space where it is settled, instead of together with the others. */
  apart?: string | null;
  consolidated?: boolean;
  spaceCount: number;
  spaceName: string;
};
type Dashboard = {
  displayName: string;
  admin: boolean;
  spaces: Space[];
  expenses: Expense[];
  balances: Balance[];
};
type State = { dashboard: Dashboard; csrfToken: string };
type Review = {
  currency: Currency;
  otherId: string;
  netMinor: string;
  blocked: boolean;
  spaces: { id: string; name: string; amountMinor: string }[];
};
type Settlement = {
  operation: "settle";
  person: string;
  currency: Currency;
  review: Review;
};
type Panel =
  | { kind: "detail" }
  | { kind: "create" }
  | { kind: "created"; id: string }
  | { kind: "balance"; person: Balance; currency: Currency };

const currencies = ["PEN", "USD"] as const;
const monthFormat = new Intl.DateTimeFormat("es-PE", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const currentYear = Number(currentMonth().slice(0, 4));
const monthOptions = Array.from({ length: currentYear - 1998 }, (_, offset) => {
  const year = currentYear + 1 - offset;
  return {
    year,
    months: Array.from({ length: 12 }, (_, index) => {
      const label = monthFormat.format(new Date(Date.UTC(year, index, 1)));
      return {
        value: `${year}-${String(index + 1).padStart(2, "0")}`,
        label: label.charAt(0).toUpperCase() + label.slice(1),
      };
    }),
  };
});
const scope = "cross-space" as const;
const looseOption = "loose";
const detail = (value: string, currency: Currency) => {
  const amount = BigInt(value);
  return (
    (amount < 0n ? "Le debes " : "Te debe ") +
    formatMoney(amount < 0n ? -amount : amount, currency)
  );
};

export class SpaceError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

export async function spaceApi<T>(
  query = "",
  options?: RequestInit,
): Promise<T> {
  const response = await fetch("/api/spaces" + query, {
    cache: "no-store",
    ...options,
  });
  const data = await response.json();
  if (!response.ok)
    throw new SpaceError(
      data.error ?? "No se pudo completar la operación.",
      response.status,
      data.code,
    );
  return data;
}

export function spaceCommand<T>(
  csrfToken: string,
  key: string,
  command: object,
) {
  return spaceApi<T>("", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": csrfToken,
      "Idempotency-Key": key,
    },
    body: JSON.stringify(command),
  });
}

function Modal({
  title,
  children,
  onClose,
  locked = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  locked?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const target = dialog.current;
    target?.showModal();
    return () => target?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className={styles.modal}
      aria-labelledby="spaces-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!locked) onClose();
      }}
    >
      <div className={styles.heading}>
        <h2 id="spaces-dialog-title">{title}</h2>
        <button className={styles.link} onClick={onClose} disabled={locked}>
          Cerrar
        </button>
      </div>
      {children}
    </dialog>
  );
}

function DashboardLists({
  spaces,
  balances,
  onChoose,
  onCreate,
  onPin,
  canLeave,
}: {
  spaces: Space[];
  balances: Balance[];
  onChoose: (balance: Balance, currency: Currency) => void;
  onCreate: () => void;
  onPin: (space: Space) => void;
  canLeave: () => boolean;
}) {
  const page = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const balanceList = useRef<HTMLUListElement>(null);
  const [limits, setLimits] = useState({ spaces: 0, balances: 0 });
  const [expanded, setExpanded] = useState({ spaces: false, balances: false });
  // They come first in the list.
  const pinned = spaces.filter((space) => space.pinned).length;

  useLayoutEffect(() => {
    const root = page.current?.parentElement;
    const cards = Array.from(grid.current?.children ?? []) as HTMLElement[];
    const rows = Array.from(
      balanceList.current?.children ?? [],
    ) as HTMLElement[];
    if (!root || !grid.current) return;
    const container = grid.current;
    function measure() {
      // Try complete rows using the actual rendered heights. The heading and
      // controls remain in flow, including when text wraps at larger zoom.
      const saved = [...cards, ...rows].map((item) => item.hidden);
      const show = (items: HTMLElement[], count: number) =>
        items.forEach((item, index) => {
          item.hidden = index >= count;
        });
      const fits = () =>
        root!.getBoundingClientRect().bottom + window.scrollY <=
        document.documentElement.clientHeight;
      const columns = Math.max(
        1,
        getComputedStyle(container).gridTemplateColumns.split(" ").length,
      );
      const firstRow = Math.min(cards.length, columns);
      show(rows, 0);
      show(cards, firstRow);
      let visibleSpaces = fits() ? firstRow : 0;
      if (pinned) {
        // What is pinned is shown even when it does not fit.
        const row = Math.max(pinned, firstRow);
        show(cards, row);
        visibleSpaces = fits() ? row : pinned;
      }
      show(cards, visibleSpaces);
      let visibleBalances = 0;
      for (let count = 1; count <= Math.min(3, rows.length); count++) {
        show(rows, count);
        if (!fits()) break;
        visibleBalances = count;
      }
      show(rows, visibleBalances);
      for (
        let count = (Math.floor(visibleSpaces / columns) + 1) * columns;
        visibleSpaces > 0 && visibleSpaces < cards.length;
        count += columns
      ) {
        show(cards, Math.min(count, cards.length));
        if (!fits()) break;
        visibleSpaces = Math.min(count, cards.length);
      }
      [...cards, ...rows].forEach((item, index) => {
        item.hidden = saved[index];
      });
      setLimits((old) =>
        old.spaces === visibleSpaces && old.balances === visibleBalances
          ? old
          : { spaces: visibleSpaces, balances: visibleBalances },
      );
    }
    let frame = requestAnimationFrame(measure);
    let width = window.innerWidth;
    const resize = () => {
      // While scrolling, phones hide the address bar and only the height
      // changes: measuring then shortens the page and makes it jump.
      if (window.innerWidth === width && window.scrollY > 0) return;
      width = window.innerWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      cancelAnimationFrame(frame);
    };
  }, [spaces, balances, pinned]);

  const moreSpaces = limits.spaces < spaces.length,
    moreBalances = limits.balances < balances.length;
  return (
    <div ref={page}>
      <section className={styles.section} aria-labelledby="spaces-title">
        <div className={styles.heading}>
          <div className={styles.headingActions}>
            <h2 id="spaces-title">Espacios</h2>
            {moreSpaces && (
              <button
                type="button"
                className={styles.link}
                aria-controls="dashboard-spaces"
                aria-expanded={expanded.spaces}
                onClick={() =>
                  setExpanded({ ...expanded, spaces: !expanded.spaces })
                }
              >
                {expanded.spaces
                  ? "Mostrar menos espacios"
                  : limits.spaces
                    ? "Mostrar más espacios"
                    : "Mostrar espacios"}
              </button>
            )}
          </div>
          <button type="button" className={styles.secondary} onClick={onCreate}>
            + Crear espacio
          </button>
        </div>
        <div ref={grid} id="dashboard-spaces" className={styles.grid}>
          {spaces.map((space, index) => (
            <div
              key={space.id}
              className={styles.card}
              hidden={
                index >= Math.max(limits.spaces, pinned) && !expanded.spaces
              }
            >
              <Link
                href={spacePath(space)}
                onNavigate={(event) => {
                  if (!canLeave()) event.preventDefault();
                }}
              >
                <SpaceImage space={space} />
                <span>
                  <strong title={space.name}>{space.name}</strong>
                  <small>
                    {space.kind === "personal" ? "Privado" : "Compartido"}
                  </small>
                </span>
              </Link>
              <button
                type="button"
                className={styles.pin}
                data-pin={space.id}
                aria-label={`Fijar ${space.name}`}
                aria-pressed={!!space.pinned}
                title={space.pinned ? "Dejar de fijar" : "Fijar al inicio"}
                onClick={() => onPin(space)}
              >
                <PushPinIcon
                  size={20}
                  weight={space.pinned ? "fill" : "regular"}
                  aria-hidden="true"
                />
              </button>
            </div>
          ))}
        </div>
      </section>
      <section className={styles.section} aria-labelledby="balances-title">
        <div className={styles.headingActions}>
          <h2 id="balances-title">Saldos</h2>
          {moreBalances && (
            <button
              type="button"
              className={styles.link}
              aria-controls="dashboard-balances"
              aria-expanded={expanded.balances}
              onClick={() =>
                setExpanded({ ...expanded, balances: !expanded.balances })
              }
            >
              {expanded.balances
                ? "Mostrar menos saldos"
                : limits.balances
                  ? "Mostrar más saldos"
                  : "Mostrar saldos"}
            </button>
          )}
        </div>
        {!balances.length && (
          <p className={styles.caption}>No tienes saldos pendientes.</p>
        )}
        {balances.length > 0 && (
          <dl className={styles.balanceTotals}>
            {balanceTotals(balances).map(({ label, totals }) => (
              <div key={label}>
                <dt className={styles.amountLabel}>{label}</dt>
                {totals.map(([currency, total]) => (
                  <dd key={currency}>{formatMoney(total, currency)}</dd>
                ))}
              </div>
            ))}
          </dl>
        )}
        <ul
          ref={balanceList}
          id="dashboard-balances"
          className={styles.balances}
        >
          {balances.map((balance, index) => (
            <li
              key={balance.id + (balance.apart ?? "")}
              hidden={index >= limits.balances && !expanded.balances}
            >
              <span>
                <strong>{balance.name}</strong>{" "}
                <small>
                  {balance.spaceCount === 1
                    ? balance.spaceName
                    : `${balance.spaceCount} espacios`}
                  {balance.consolidated ? " · consolidado" : ""}
                </small>
              </span>
              <div className={styles.balanceActions}>
                {currencies
                  .filter((currency) => balance[currency] !== "0")
                  .map((currency) => (
                    <button
                      key={currency}
                      type="button"
                      className={styles.link}
                      onClick={() => onChoose(balance, currency)}
                    >
                      {detail(balance[currency], currency)}
                    </button>
                  ))}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export default function SpacesHome() {
  const router = useRouter();
  const [month, setMonth] = useState(currentMonth);
  const [state, setState] = useState<State | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [pending, setPending] = useState<PendingOperation<Settlement> | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const requestKey = useRef<string | null>(null);
  const [contacts, setContacts] = useState<Choice[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [type, setType] = useState<BalanceType>("pair");
  const [entry, setEntry] = useState<{
    space: string;
    carry?: EntryCarry;
  } | null>(null);
  const entryTrigger = useRef<HTMLButtonElement>(null);
  const { register, canLeave } = useNavigationGuards();
  const navigation = useMemo(
    () => ({
      revision: 0,
      register,
      expire: () => window.location.replace("/entrar"),
    }),
    [register],
  );

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const fresh = await spaceApi<State>("?month=" + month, { signal });
        if (!signal?.aborted) setState(fresh);
      } catch (cause) {
        if (signal?.aborted) return;
        if (cause instanceof SpaceError && cause.status === 401) {
          window.location.replace("/entrar");
          return;
        }
        setError(
          cause instanceof Error
            ? cause.message
            : "No se pudo cargar el inicio.",
        );
      }
    },
    [month],
  );
  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => load(controller.signal));
    return () => controller.abort();
  }, [load]);
  useEffect(() => {
    if (!state?.csrfToken) return;
    let active = true;
    void recoverPending<Settlement>(
      state.csrfToken,
      sessionStorage,
      scope,
    ).then((saved) => {
      if (active && saved) setPending(saved);
    });
    return () => {
      active = false;
    };
  }, [state?.csrfToken]);
  useEffect(() => {
    if (!state) return;
    let active = true;
    // A confirmation interrupted here is checked again after reloading.
    void (async () => {
      for (const space of state.dashboard.spaces)
        if (
          await recoverPending(
            state.csrfToken,
            sessionStorage,
            `imports:${space.id}`,
          )
        ) {
          if (active) setEntry((current) => current ?? { space: space.id });
          return;
        }
    })();
    return () => {
      active = false;
    };
  }, [state]);

  function open(value: Panel) {
    requestKey.current = null;
    setError("");
    setMessage("");
    setPanel(value);
  }
  async function selectBalance(person: Balance, currency: Currency) {
    if (person.apart) {
      if (canLeave())
        router.push(
          `/espacios/${person.apart}/pagos${person.consolidated ? `?vista=consolidado&moneda=${currency}` : ""}`,
        );
      return;
    }
    if (pending) {
      setError("Resuelve la liquidación pendiente antes de iniciar otra.");
      return;
    }
    open({ kind: "balance", person, currency });
    setReview(null);
    setBusy(true);
    try {
      setReview(
        (
          await spaceApi<{ review: Review }>(
            `?person=${person.id}&currency=${currency}`,
          )
        ).review,
      );
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function openCreate() {
    open({ kind: "create" });
    setChosen([]);
    setType("pair");
    setContacts(null);
    void usersApi<{ contacts: Choice[] }>("/api/contacts")
      .then((data) => setContacts(data.contacts))
      .catch((cause) => setError(reason(cause)));
  }
  /** Sent once at a time; the list comes back in its new order. */
  async function pin(space: Space) {
    if (!state || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await spaceCommand(state.csrfToken, crypto.randomUUID(), {
        operation: "pin",
        space: space.id,
        pinned: !space.pinned,
      });
      await load();
      requestAnimationFrame(() => {
        const button = document.querySelector<HTMLElement>(
          `[data-pin="${space.id}"]`,
        );
        button?.focus();
      });
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function createSpace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!state || busy) return;
    const fields = new FormData(event.currentTarget);
    const key = (requestKey.current ??= crypto.randomUUID());
    setBusy(true);
    setError("");
    try {
      const file = fields.get("image");
      const data =
        file instanceof File && file.size ? await reduceImage(file) : null;
      const result = await spaceCommand<{ id: string }>(state.csrfToken, key, {
        operation: "create",
        name: fields.get("name"),
        people: chosen,
        type,
      });
      if (data)
        try {
          await spaceCommand(state.csrfToken, crypto.randomUUID(), {
            operation: "image",
            space: result.id,
            data,
          });
        } catch {
          // The space already exists: never offer to create it again.
          setPanel({ kind: "created", id: result.id });
          return;
        }
      router.push(`/espacios/${result.id}/pagos`);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function settle(plan?: Review) {
    if (!state || busy || (!plan && !pending)) return;
    const operation = pending ?? {
      key: crypto.randomUUID(),
      command: {
        operation: "settle" as const,
        person: plan!.otherId,
        currency: plan!.currency,
        review: plan!,
      },
    };
    setBusy(true);
    setError("");
    try {
      // Keep the exact reviewed plan and idempotency key if the request outcome is unknown.
      await rememberPending(operation, state.csrfToken, sessionStorage, scope);
      setPending(operation);
      await spaceCommand(state.csrfToken, operation.key, operation.command);
      forgetPending(sessionStorage, scope);
      setPending(null);
      setPanel(null);
      setMessage("Liquidación registrada.");
      await load();
    } catch (cause) {
      if (
        cause instanceof SpaceError &&
        (cause.code === "STALE_VERSION" || [400, 403].includes(cause.status))
      ) {
        forgetPending(sessionStorage, scope);
        setPending(null);
        setReview(null);
      }
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function closeEntry() {
    setEntry(null);
    requestAnimationFrame(() => entryTrigger.current?.focus());
  }
  async function logout() {
    if (!state || !canLeave()) return;
    try {
      const response = await fetch("/api/access/logout", {
        method: "POST",
        headers: { "X-CSRF-Token": state.csrfToken },
      });
      if (!response.ok) throw new Error("No se pudo cerrar la sesión.");
      window.location.replace("/entrar");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  const data = state?.dashboard;
  const totals = data?.expenses.reduce(
    (acc, expense) => {
      acc[expense.currency] += BigInt(expense.shareMinor);
      return acc;
    },
    { PEN: 0n, USD: 0n },
  );
  const entrySpace = data?.spaces.find((space) => space.id === entry?.space);
  const spaces = useMemo(
    () => (state?.dashboard.spaces ?? []).filter((space) => !space.loose),
    [state],
  );
  const looseId = data?.spaces.find((space) => space.loose)?.id ?? looseOption;
  /** The first time, its private ledger is created here. */
  async function changeEntrySpace(space: string, carry: EntryCarry) {
    if (space !== looseOption) return setEntry({ space, carry });
    setError("");
    try {
      const created = await spaceCommand<{ space: string }>(
        state!.csrfToken,
        crypto.randomUUID(),
        { operation: "loose", names: [] },
      );
      await load();
      setEntry({ space: created.space, carry });
    } catch (cause) {
      setError((cause as Error).message);
    }
  }
  const currentReview = pending?.command.review ?? review;
  return (
    <TripNavigation.Provider value={navigation}>
      <div className={styles.page}>
        <div className={styles.top}>
          <div className={styles.wrap}>
            <span className={styles.brand}>Gastos compartidos</span>
            {data && (
              <div className={styles.account}>
                <AccountControls
                  name={data.displayName}
                  admin={data.admin}
                  canLeave={canLeave}
                  onLogout={() => void logout()}
                />
                <button
                  ref={entryTrigger}
                  className={`${styles.primary} ${styles.addExpense}`}
                  disabled={!data.spaces.length}
                  onClick={() => {
                    setMessage("");
                    setError("");
                    // Pinning a shared space does not change where it starts.
                    setEntry({
                      space: (
                        data.spaces.find(
                          (space) => space.kind === "personal",
                        ) ?? data.spaces[0]
                      ).id,
                    });
                  }}
                >
                  <PlusIcon size={19} weight="bold" aria-hidden="true" />{" "}
                  Ingresar gasto
                </button>
              </div>
            )}
          </div>
        </div>
        <main className={styles.wrap}>
          {entry && entrySpace && data && (
            <ExpenseWindow title="expense-entry-title" wide>
              {error ? <p role="alert">{error}</p> : null}
              <ImportWorkspace
                key={entry.space}
                spaceId={entry.space}
                spaceName={entrySpace.name}
                personal={entrySpace.kind === "personal"}
                loose={entrySpace.loose}
                spaces={[
                  ...spaces.map((space) => ({
                    id: space.id,
                    name: space.name,
                    personal: space.kind === "personal",
                  })),
                  { id: looseId, name: "Gasto suelto con otras personas" },
                ]}
                carry={entry.carry}
                onSpaceChange={(space, carry) =>
                  void changeEntrySpace(space, carry)
                }
                onClose={closeEntry}
                onSaved={() => {
                  closeEntry();
                  setMessage("Gastos guardados.");
                  void load();
                }}
              />
            </ExpenseWindow>
          )}
          {message && <p role="status">{message}</p>}
          <section aria-labelledby="my-expenses">
            <div className={styles.heading}>
              <div className={styles.headingActions}>
                <h1 id="my-expenses">Gastos</h1>
                {data && (
                  <button
                    className={styles.link}
                    onClick={() => open({ kind: "detail" })}
                  >
                    Ver detalle de gastos
                  </button>
                )}
              </div>
              <select
                aria-label="Mes de gastos"
                value={month}
                onChange={(event) => setMonth(event.target.value)}
              >
                {monthOptions.map(({ year, months }) => (
                  <optgroup key={year} label={String(year)}>
                    {months.map(({ value, label }) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
            {totals && (
              <>
                <p className={styles.amountLabel}>Tu gasto del mes</p>
                <div className={styles.amounts}>
                  {currencies.map((currency) => (
                    <span key={currency}>
                      {formatMoney(totals[currency], currency)}
                    </span>
                  ))}
                </div>
              </>
            )}
          </section>
          {!data && !error && <p role="status">Cargando tus espacios…</p>}
          {data && (
            <DashboardLists
              spaces={spaces}
              balances={data.balances}
              canLeave={canLeave}
              onPin={(space) => void pin(space)}
              onCreate={() => {
                if (!canLeave()) return;
                setEntry(null);
                openCreate();
              }}
              onChoose={(person, currency) =>
                void selectBalance(person, currency)
              }
            />
          )}
          {!panel && !entry && error && (
            <p role="alert">
              {error}{" "}
              <button className={styles.link} onClick={() => void load()}>
                Reintentar
              </button>
            </p>
          )}
          {!panel && pending && (
            <p>
              <button
                className={styles.link}
                onClick={() =>
                  setPanel({
                    kind: "balance",
                    person: {
                      id: pending.command.person,
                      name: "Liquidación pendiente",
                      PEN: "0",
                      USD: "0",
                      spaceCount: 0,
                      spaceName: "",
                    },
                    currency: pending.command.currency,
                  })
                }
              >
                Recuperar liquidación
              </button>
            </p>
          )}
        </main>
        {panel && (
          <Modal
            title={
              panel.kind === "detail"
                ? "Detalle de gastos"
                : panel.kind === "create"
                  ? "Crear espacio"
                  : panel.kind === "created"
                    ? "Espacio creado"
                    : panel.person.name
            }
            onClose={() => {
              setPanel(null);
              setError("");
            }}
            locked={busy}
          >
            {error && <p role="alert">{error}</p>}
            {panel.kind === "detail" &&
              (data?.expenses.length ? (
                <ul className={styles.detailList}>
                  {data.expenses.map((expense) => (
                    <li key={expense.id}>
                      <details>
                        <summary>
                          {expense.description} ·{" "}
                          {formatMoney(
                            BigInt(expense.shareMinor),
                            expense.currency,
                          )}
                        </summary>
                        <p>
                          {expense.date} · {expense.spaceName}
                        </p>
                        <p>
                          Importe total{" "}
                          {formatMoney(
                            BigInt(expense.amountMinor),
                            expense.currency,
                          )}{" "}
                          · Tu parte{" "}
                          {formatMoney(
                            BigInt(expense.shareMinor),
                            expense.currency,
                          )}
                        </p>
                        <Link
                          className={styles.link}
                          href={`/espacios/${expense.spaceId}`}
                          onNavigate={(event) => {
                            if (!canLeave()) event.preventDefault();
                          }}
                        >
                          {data.spaces.find(
                            (space) => space.id === expense.spaceId,
                          )?.loose
                            ? "Ver gastos sueltos"
                            : "Abrir espacio"}
                        </Link>
                      </details>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>Sin gastos en este mes.</p>
              ))}
            {panel.kind === "create" && (
              <form
                className={styles.form}
                onSubmit={(event) => void createSpace(event)}
              >
                <label>
                  Nombre{" "}
                  <input
                    name="name"
                    required
                    maxLength={80}
                    onChange={() => {
                      requestKey.current = null;
                    }}
                  />
                </label>
                <label>
                  Imagen (opcional){" "}
                  <input name="image" type="file" accept="image/*" />
                </label>
                {contacts ? (
                  <ContactPicker
                    legend="Personas (opcional)"
                    contacts={contacts}
                    chosen={chosen}
                    csrf={state!.csrfToken}
                    disabled={busy}
                    onChoose={(people) => {
                      requestKey.current = null;
                      setChosen(people);
                    }}
                    onAdded={(contact) => {
                      requestKey.current = null;
                      setContacts((current) => [contact, ...(current ?? [])]);
                      setChosen((current) => [...current, contact.id]);
                    }}
                  />
                ) : error ? null : (
                  <p role="status">Cargando contactos…</p>
                )}
                <BalanceTypeChoice
                  value={type}
                  disabled={busy}
                  onChange={(value) => {
                    requestKey.current = null;
                    setType(value);
                  }}
                />
                <button className={styles.primary} disabled={busy}>
                  Crear espacio
                </button>
              </form>
            )}
            {panel.kind === "created" && (
              <>
                <p role="alert">
                  No se pudo guardar la imagen. Puedes agregarla desde el
                  espacio.
                </p>
                <Link
                  className={styles.link}
                  href={`/espacios/${panel.id}/pagos`}
                >
                  Abrir espacio
                </Link>
              </>
            )}
            {panel.kind === "balance" && (
              <>
                {busy && !currentReview && (
                  <p role="status">Cargando desglose…</p>
                )}
                {currentReview && (
                  <>
                    <ul className={styles.detailList}>
                      {currentReview.spaces.map((part) => (
                        <li key={part.id}>
                          <strong>{part.name}</strong> ·{" "}
                          {part.amountMinor === "0"
                            ? "Saldo neto cero"
                            : detail(part.amountMinor, currentReview.currency)}
                        </li>
                      ))}
                    </ul>
                    <p>
                      <strong>
                        {detail(currentReview.netMinor, currentReview.currency)}
                      </strong>
                    </p>
                    {currentReview.blocked ? (
                      <p>
                        Revisa los pagos pendientes o la configuración de los
                        espacios antes de liquidar.
                      </p>
                    ) : BigInt(currentReview.netMinor) > 0n ||
                      pending ||
                      panel.person.managed ? (
                      <>
                        <p>
                          {BigInt(currentReview.netMinor) > 0n
                            ? "Confirma cuando hayas recibido la transferencia fuera de la app."
                            : "Esta persona no tiene acceso. Confirma en su nombre cuando haya recibido tu transferencia fuera de la app."}
                        </p>
                        <button
                          className={styles.primary}
                          disabled={busy}
                          onClick={() => void settle(currentReview)}
                        >
                          {pending
                            ? "Reintentar liquidación"
                            : "Confirmar recepción"}
                        </button>
                      </>
                    ) : (
                      <p>
                        Quien reciba la transferencia confirmará la liquidación.
                        Si no tiene acceso, la registra quien creó el espacio.
                      </p>
                    )}
                  </>
                )}
              </>
            )}
          </Modal>
        )}
      </div>
    </TripNavigation.Provider>
  );
}
