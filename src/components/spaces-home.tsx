"use client";

import Link from "next/link";
import { EyeIcon, EyeSlashIcon, PushPinIcon } from "@phosphor-icons/react";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { formatMoney, type Currency } from "@/domain/money";
import {
  forgetPending,
  recoverPending,
  rememberPending,
  type PendingOperation,
} from "@/domain/pending-operation";
import {
  deniable,
  paymentTitle,
  subtotal,
  type PaymentMovement,
} from "@/domain/movements";
import type { SpaceStatement } from "@/server/person-movements";
import {
  movementDate,
  PaymentDetail,
  Statement,
  StatementGuide,
} from "./movements";
import { AppFrame } from "./app-shell";
import { BalanceTypeChoice } from "./balance-type";
import ContactPicker, { type Choice } from "./contact-picker";
import { message as reason, usersApi } from "./users-client";
import { reduceImage, SpaceImage } from "./space-image";
import { Amount, hideAmounts, useHiddenAmounts } from "./hide-amounts";
import MonthSelect from "./month-select";
import { PayForPicker, type OwedPart } from "./pay-for";
import SpaceModal from "./space-modal";
import {
  currentMonth,
  spaceApi,
  spaceCommand,
  SpaceError,
} from "./space-client";
import { useNavigationGuards } from "./trip-navigation";
import styles from "./spaces-home.module.css";

/** What each member may do is decided by PostgreSQL. */
export type BalanceType = "pair" | "group";
/** One net amount per currency: what they owe you minus what you owe. */
function balanceTotals(balances: Balance[]) {
  return currencies.map((currency) => {
    const net = balances.reduce(
      (sum, balance) => sum + BigInt(balance[currency]),
      0n,
    );
    return {
      currency,
      label: net > 0n ? "Te deben" : net < 0n ? "Debes" : "Saldo",
      total: net < 0n ? -net : net,
    };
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
  /** One shared expense of Personal: not listed as a space. */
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
  settled?: Even[];
};
/** Nothing is owed in the spaces they share. */
type Even = { id: string; name: string; since: string | null };
type State = { dashboard: Dashboard; csrfToken: string };
type Review = {
  currency: Currency;
  otherId: string;
  netMinor: string;
  blocked: boolean;
  spaces: {
    id: string;
    name: string;
    amountMinor: string;
    /** Without a description: an earlier payment that a correction left over. */
    expenses?: {
      description: string | null;
      spentOn: string | null;
      amountMinor: string;
      /** The debtor's own part, when more is known about who pays it. */
      own?: boolean;
      /** Somebody else's part, which the debtor pays. */
      partOf?: string;
      /** Whom the creditor pays it for the debtor. */
      paidTo?: string;
    }[];
  }[];
};
type Origin = NonNullable<Review["spaces"][number]["expenses"]>[number];
/** «tu parte», «su parte» or whose part it is, and who pays whom. */
function originText(origin: Origin, other: string) {
  const owe = origin.amountMinor.startsWith("-");
  const date = origin.spentOn?.split("-").reverse().join("/");
  const title = origin.description ?? "Ajuste por pagos anteriores";
  if (origin.partOf)
    return {
      title: `${title} · parte de ${origin.partOf}`,
      note: owe
        ? `Pagas tú por ${origin.partOf}`
        : `${other} paga por ${origin.partOf}`,
    };
  return {
    title: origin.own ? `${title} · ${owe ? "tu" : "su"} parte` : title,
    note: origin.paidTo
      ? owe
        ? `${other} se la paga a ${origin.paidTo}`
        : `Se la pagas tú a ${origin.paidTo}`
      : date,
  };
}
type Settlement = {
  operation: "settle";
  person: string;
  currency: Currency;
  review: Review;
  paidOn?: string;
};
type OpenPayment = {
  payment: PaymentMovement;
  space: SpaceStatement;
  spaceId: string;
};
type Panel =
  | { kind: "create" }
  | { kind: "created"; id: string }
  | { kind: "balance"; person: Balance; currency: Currency }
  | { kind: "payFor"; person: Balance; currency: Currency }
  | { kind: "settled"; person: Even };

const currencies = ["PEN", "USD"] as const;
const scope = "cross-space" as const;
const detail = (value: string, currency: Currency) => {
  const amount = BigInt(value);
  return (
    (amount < 0n ? "Le debes " : "Te debe ") +
    formatMoney(amount < 0n ? -amount : amount, currency)
  );
};

/** Beside the total of its space, a minus sign is enough. */
const signed = (value: string, currency: Currency) => {
  const amount = BigInt(value);
  return (
    (amount < 0n ? "− " : "") +
    formatMoney(amount < 0n ? -amount : amount, currency)
  );
};

function DashboardLists({
  spaces,
  balances,
  hidden,
  settled,
  onChoose,
  onSettled,
  onCreate,
  onPin,
  canLeave,
}: {
  spaces: Space[];
  balances: Balance[];
  /** The amounts are covered; who owes whom is not. */
  hidden: boolean;
  settled: Even[];
  onChoose: (balance: Balance, currency: Currency) => void;
  onSettled: (person: Even) => void;
  onCreate: () => void;
  onPin: (space: Space) => void;
  canLeave: () => boolean;
}) {
  const page = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const balanceList = useRef<HTMLUListElement>(null);
  const settledPart = useRef<HTMLDivElement>(null);
  const [limits, setLimits] = useState({ spaces: 0, balances: 0 });
  const [expanded, setExpanded] = useState({ spaces: false, balances: false });
  const [showSettled, setShowSettled] = useState(false);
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
      // Who is even comes last and never takes the place of a balance.
      const extra = settledPart.current?.offsetHeight ?? 0;
      const fits = () =>
        root!.getBoundingClientRect().bottom + window.scrollY - extra <=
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
  }, [spaces, balances, pinned, hidden]);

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
          <>
            <p id="balance-totals" className={styles.amountLabel}>
              En total
            </p>
            <dl className={styles.amounts} aria-labelledby="balance-totals">
              {balanceTotals(balances).map(({ currency, label, total }) => (
                <div key={currency}>
                  <dt>{label}</dt>
                  <dd>
                    <Amount value={total} currency={currency} hidden={hidden} />
                  </dd>
                </div>
              ))}
            </dl>
          </>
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
                      {hidden ? (
                        <>
                          {BigInt(balance[currency]) < 0n
                            ? "Le debes "
                            : "Te debe "}
                          <Amount value={0n} currency={currency} hidden />
                        </>
                      ) : (
                        detail(balance[currency], currency)
                      )}
                    </button>
                  ))}
              </div>
            </li>
          ))}
        </ul>
        {settled.length > 0 && (
          <div ref={settledPart}>
            <button
              type="button"
              className={`${styles.link} ${styles.settledToggle}`}
              aria-expanded={showSettled}
              aria-controls="dashboard-settled"
              onClick={() => setShowSettled(!showSettled)}
            >
              {showSettled
                ? "Ocultar saldados"
                : `Ver saldados (${settled.length})`}
            </button>
            <ul
              id="dashboard-settled"
              className={styles.balances}
              hidden={!showSettled}
            >
              {settled.map((person) => (
                <li key={person.id}>
                  <span>
                    <strong>{person.name}</strong>{" "}
                    <small>
                      {person.since
                        ? `Al día desde el ${movementDate(person.since)}`
                        : "Al día"}
                    </small>
                  </span>
                  <div className={styles.balanceActions}>
                    <button
                      type="button"
                      className={styles.link}
                      aria-label={`Ver movimientos con ${person.name}`}
                      onClick={() => onSettled(person)}
                    >
                      Ver movimientos
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}

/** Everything spent and paid with one person, space by space. */
function PersonStatements({
  spaces,
  person,
  only,
  onOpen,
}: {
  spaces: SpaceStatement[];
  person: string;
  /** The balance being read is of one currency. */
  only?: Currency;
  onOpen: (payment: OpenPayment) => void;
}) {
  return (
    <div className={styles.statements}>
      <StatementGuide other={person} />
      {spaces.map((space) => {
        const rows = only
          ? space.rows.filter((row) => row.currency === only)
          : space.rows;
        if (!rows.length) return null;
        const names = (id: string) => space.names[id] ?? "Participante";
        return (
          <section key={space.id} aria-label={space.name}>
            <h3>
              {space.name}
              <span>
                {" "}
                ·{" "}
                {subtotal(rows)
                  .filter((one) => one.amountMinor !== 0n)
                  .map((one) =>
                    detail(one.amountMinor.toString(), one.currency),
                  )
                  .join(" · ") || "Al día"}
              </span>
            </h3>
            <Statement
              rows={rows}
              me={space.me}
              other={person}
              name={names}
              onOpen={(payment) =>
                onOpen({
                  payment,
                  space,
                  spaceId: space.rows.find((row) => row.key === payment.key)!
                    .spaceId,
                })
              }
            />
          </section>
        );
      })}
    </div>
  );
}

export default function SpacesHome() {
  const router = useRouter();
  const hidden = useHiddenAmounts();
  const [month, setMonth] = useState(currentMonth);
  const [state, setState] = useState<State | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [paidOn, setPaidOn] = useState("");
  const [owed, setOwed] = useState<OwedPart[]>([]);
  /** With the person of the panel; null when they could not be read. */
  const [movements, setMovements] = useState<SpaceStatement[] | null>(null);
  const [payment, setPayment] = useState<OpenPayment | null>(null);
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
  /** With the creator, more than two: only then there is something to net. */
  const canNet = chosen.length > 1;
  const guards = useNavigationGuards();
  const { canLeave } = guards;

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
  function open(value: Panel) {
    requestKey.current = null;
    setError("");
    setMessage("");
    setMovements(null);
    setPayment(null);
    setPanel(value);
  }
  async function selectSettled(person: Even) {
    open({ kind: "settled", person });
    setBusy(true);
    try {
      const data = await spaceApi<{ movements: SpaceStatement[] }>(
        `?movements=${person.id}`,
      );
      setMovements(data.movements);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function selectBalance(
    person: Balance,
    currency: Currency,
    notice = "",
  ) {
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
    setMessage(notice);
    setReview(null);
    setPaidOn("");
    setOwed([]);
    setBusy(true);
    try {
      const [{ review }, { options }, { movements }] = await Promise.all([
        spaceApi<{ review: Review }>(
          `?person=${person.id}&currency=${currency}`,
        ),
        // Only a shortcut: without it the balance is still shown.
        spaceApi<{ options?: OwedPart[] }>(
          `?owed=${person.id}&currency=${currency}`,
        ).catch(() => ({ options: [] })),
        // Without them the pending parts are listed, as the review brings them.
        spaceApi<{ movements?: SpaceStatement[] }>(
          `?movements=${person.id}`,
        ).catch(() => ({ movements: undefined })),
      ]);
      setMovements(movements ?? null);
      setReview(review);
      setOwed(options ?? []);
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
        type: canNet ? type : "pair",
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
        ...(paidOn ? { paidOn } : {}),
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
  const data = state?.dashboard;
  const totals = data?.expenses.reduce(
    (acc, expense) => {
      acc[expense.currency] += BigInt(expense.shareMinor);
      return acc;
    },
    { PEN: 0n, USD: 0n },
  );
  const spaces = useMemo(
    () => (state?.dashboard.spaces ?? []).filter((space) => !space.loose),
    [state],
  );
  const currentReview = pending?.command.review ?? review;
  return (
    <AppFrame
      home
      canAdd
      account={state}
      guards={guards}
      onOpen={() => {
        setMessage("");
        setError("");
      }}
      onSaved={() => {
        setMessage("Gastos guardados.");
        void load();
      }}
    >
      <div className={styles.page}>
        <main className={styles.wrap}>
          {message && !panel && <p role="status">{message}</p>}
          <section aria-labelledby="my-expenses">
            <div className={styles.heading}>
              <div className={styles.headingActions}>
                <h1 id="my-expenses">Gastos</h1>
                {data && (
                  <Link
                    className={styles.link}
                    href={`/detalle?mes=${month}`}
                    onNavigate={(event) => {
                      if (!canLeave()) event.preventDefault();
                    }}
                  >
                    Ver detalle de gastos
                  </Link>
                )}
              </div>
              <MonthSelect value={month} onChange={setMonth} />
            </div>
            {totals && (
              <>
                <div className={styles.monthLabel}>
                  <p className={styles.amountLabel}>Tu gasto del mes</p>
                  <button
                    type="button"
                    className={styles.eye}
                    onClick={() => hideAmounts(!hidden)}
                  >
                    {hidden ? (
                      <EyeIcon size={20} aria-hidden="true" />
                    ) : (
                      <EyeSlashIcon size={20} aria-hidden="true" />
                    )}
                    {hidden ? "Mostrar montos" : "Ocultar montos"}
                  </button>
                </div>
                <div className={styles.amounts}>
                  {currencies.map((currency) => (
                    <span key={currency}>
                      <Amount
                        value={totals[currency]}
                        currency={currency}
                        hidden={hidden}
                      />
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
              settled={data.settled ?? []}
              onSettled={(person) => void selectSettled(person)}
              hidden={hidden}
              canLeave={canLeave}
              onPin={(space) => void pin(space)}
              onCreate={() => {
                if (!canLeave()) return;
                openCreate();
              }}
              onChoose={(person, currency) =>
                void selectBalance(person, currency)
              }
            />
          )}
          {!panel && error && (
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
        {panel?.kind === "payFor" && state && (
          <PayForPicker
            person={panel.person.name}
            currency={panel.currency}
            options={owed}
            csrfToken={state.csrfToken}
            onClose={() => {
              setPanel({ ...panel, kind: "balance" });
              setError("");
            }}
            onDone={(notice) => {
              void load();
              void selectBalance(panel.person, panel.currency, notice);
            }}
            onStale={(notice) => {
              void load();
              void selectBalance(panel.person, panel.currency, notice);
            }}
          />
        )}
        {panel && panel.kind !== "payFor" && (
          <SpaceModal
            title={
              panel.kind === "create"
                ? "Crear espacio"
                : panel.kind === "created"
                  ? "Espacio creado"
                  : payment
                    ? paymentTitle(
                        payment.payment,
                        payment.space.me,
                        (id) => payment.space.names[id] ?? "Participante",
                      )
                    : panel.person.name
            }
            subtitle={
              panel.kind === "settled" && !payment ? "Están al día" : undefined
            }
            wide={panel.kind === "balance" || panel.kind === "settled"}
            onClose={() => {
              // From a payment, back to the account it belongs to.
              if (payment) return setPayment(null);
              setPanel(null);
              setError("");
            }}
            locked={busy}
          >
            {error && <p role="alert">{error}</p>}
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
                {canNet ? (
                  <BalanceTypeChoice
                    value={type}
                    disabled={busy}
                    onChange={(value) => {
                      requestKey.current = null;
                      setType(value);
                    }}
                  />
                ) : null}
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
            {panel.kind === "balance" && !payment && (
              <>
                {message && (
                  <p role="status" className={styles.notice}>
                    {message}
                  </p>
                )}
                {busy && !currentReview && (
                  <p role="status">Cargando desglose…</p>
                )}
                {currentReview && (
                  <div className={styles.breakdown}>
                    <div>
                      <p className={styles.balanceNow}>
                        <strong>
                          {currentReview.netMinor === "0"
                            ? "Sin deuda entre ustedes"
                            : detail(
                                currentReview.netMinor,
                                currentReview.currency,
                              )}
                        </strong>
                      </p>
                      {owed.length > 0 && !pending && (
                        <button
                          type="button"
                          className={`${styles.secondary} ${styles.full}`}
                          disabled={busy}
                          onClick={() => {
                            setMessage("");
                            setError("");
                            setPanel({ ...panel, kind: "payFor" });
                          }}
                        >
                          Pagar por otra persona
                        </button>
                      )}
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
                          <label className={styles.paidOn}>
                            Fecha del pago (opcional)
                            <input
                              type="date"
                              min="2000-01-01"
                              max="2100-12-31"
                              disabled={busy || !!pending}
                              value={
                                pending
                                  ? (pending.command.paidOn ?? "")
                                  : paidOn
                              }
                              onChange={(event) =>
                                setPaidOn(event.target.value)
                              }
                            />
                            <small>
                              Si la dejas vacía, se usará la fecha de hoy.
                            </small>
                          </label>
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
                          Quien reciba la transferencia confirmará la
                          liquidación. Si no tiene acceso, la registra quien
                          creó el espacio.
                        </p>
                      )}
                    </div>
                    {movements && !pending ? (
                      <PersonStatements
                        spaces={movements}
                        person={panel.person.name}
                        only={currentReview.currency}
                        onOpen={setPayment}
                      />
                    ) : (
                      <ul className={styles.detailList}>
                        {currentReview.spaces.map((part) => (
                          <li key={part.id}>
                            <strong>{part.name}</strong> ·{" "}
                            {part.amountMinor === "0"
                              ? "Saldo neto cero"
                              : detail(
                                  part.amountMinor,
                                  currentReview.currency,
                                )}
                            {part.expenses?.length ? (
                              <ul className={styles.origins}>
                                {part.expenses.map((origin, index) => {
                                  const text = originText(
                                    origin,
                                    panel.person.name,
                                  );
                                  return (
                                    <li key={index}>
                                      <span>
                                        {text.title}
                                        {text.note ? (
                                          <small>{text.note}</small>
                                        ) : null}
                                      </span>
                                      <span>
                                        {signed(
                                          origin.amountMinor,
                                          currentReview.currency,
                                        )}
                                      </span>
                                    </li>
                                  );
                                })}
                              </ul>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </>
            )}
            {panel.kind === "settled" &&
              !payment &&
              (movements ? (
                <PersonStatements
                  spaces={movements}
                  person={panel.person.name}
                  onOpen={setPayment}
                />
              ) : error ? null : (
                <p role="status">Cargando movimientos…</p>
              ))}
            {payment && (
              <PaymentDetail
                payment={payment.payment}
                me={payment.space.me}
                name={(id) => payment.space.names[id] ?? "Participante"}
                place={
                  payment.payment.source === "home"
                    ? undefined
                    : payment.space.name
                }
              >
                {deniable(payment.payment, (id) =>
                  payment.space.me.includes(id),
                ) ? (
                  <Link
                    className="payment-detail-link"
                    href={`/espacios/${payment.spaceId}/pagos?negar=${encodeURIComponent(payment.payment.key)}`}
                  >
                    {payment.payment.receiverId
                      ? "Marcar como no recibido"
                      : "Revertir consolidación"}
                  </Link>
                ) : null}
                <button
                  type="button"
                  className={styles.link}
                  onClick={() => setPayment(null)}
                >
                  Volver a los movimientos
                </button>
              </PaymentDetail>
            )}
          </SpaceModal>
        )}
      </div>
    </AppFrame>
  );
}
