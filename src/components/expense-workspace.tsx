"use client";
import { anyDate, DateRangeFields, inRange } from "./date-range";
import LoosePeople, { unnamed } from "./loose-people";
import SavePlace, {
  placeTitle,
  type Place,
  type PlacePerson,
  type PlaceStep,
} from "./save-place";
import { useShareGroup } from "./share-expense";
import split from "./reparto.module.css";
import {
  BankData,
  DetailsFields,
  nameOf,
  PlaceNote,
  searchable,
  useHints,
  type Details,
} from "./expense-details";
import ExpenseWindow from "./expense-window";
import { boughtIn, cleanBank, placeBeyond } from "@/domain/expense-source";
import {
  isPayer,
  mainPayer,
  payerNames,
  payersProblem,
  whoPaid,
  type Paid,
  debtsOf,
} from "@/domain/payers";
import PaidBy, { WhoOwes } from "./paid-by";
import { PersonLine } from "./split-parts";
import styles from "./expense-entry.module.css";
import guide from "./expense-guide.module.css";
import {
  ItemFields,
  ItemList,
  ItemPayers,
  itemsProblem,
  SavedItems,
} from "./expense-items";
import SplitLink, { invitable, useOpenSplits } from "./split-link";
import { canActFor, useSpaceApi } from "./space-client";
import Link from "next/link";
import {
  CaretDownIcon,
  CaretRightIcon,
  CaretDoubleDownIcon,
  CaretDoubleUpIcon,
  FunnelIcon,
  XIcon,
} from "@phosphor-icons/react";
import { MovedNote, selectionTotal, useMove } from "./move-expenses";
import {
  PartNote,
  payable,
  PayButton,
  PayingNote,
  usePayFor,
  type PayRequest,
} from "./pay-for";
import PinLogin from "./pin-login";
import { useTripNavigation, useTripNavigationGuard } from "./trip-navigation";
import {
  rememberPending,
  recoverPending,
  forgetPending,
} from "@/domain/pending-operation";
import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  equalSplit,
  formatMoney,
  isIndividual,
  parseMoney,
  shareOf,
  validateCustomSplit,
  type Currency,
  type Split,
} from "@/domain/money";
import {
  draftItems,
  itemPeople,
  itemShares,
  settledItems,
  type DraftItem,
  type ExpenseItem,
} from "@/domain/expense-items";
import type { CurrencySummary } from "@/domain/summary";
import {
  deniable,
  merge,
  paymentNotes,
  paymentTitle,
  spacePayments,
  type PaymentMovement,
} from "@/domain/movements";
import {
  movementDate,
  PaymentCard,
  PaymentDetail,
  PaymentIcon,
  paymentName,
  PaymentValue,
  typeFilter,
} from "./movements";
import PaymentModal from "./payment-modal";
import type { PaymentContext } from "@/server/payment-repository";
import type {
  ExpenseCommand,
  ExpenseRecord,
} from "@/server/expense-repository";
import type { SessionContext } from "@/server/access-repository";
type Context = SessionContext & { csrfToken: string };
type SummaryResponse = {
  summary: Record<Currency, CurrencySummary>;
  settlementMode?: "separate" | "consolidated";
  originalExpenseTotals?: Record<Currency, string>;
};
class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...options,
    credentials: "same-origin",
    cache: "no-store",
  });
  const data = await response.json();
  if (!response.ok)
    throw new ApiError(
      typeof data.error === "string"
        ? data.error
        : "No se pudo completar la operación.",
      response.status,
      data.code,
    );
  return data as T;
}
const decimal = (value: string) => {
  const n = BigInt(value);
  return `${n / 100n}.${(n % 100n).toString().padStart(2, "0")}`;
};
type SplitMode = "equal" | "custom" | "items";
function sharedEqually({
  amountMinor,
  payerId,
  payers,
  splits,
}: Pick<ExpenseRecord, "splits" | "amountMinor" | "payerId" | "payers">) {
  try {
    const equal = new Map(
      equalSplit(
        BigInt(amountMinor),
        splits.map((part) => part.participantId),
        mainPayer({ payerId, payers }),
      ).map((part) => [part.participantId, part.amountMinor]),
    );
    return splits.every(
      (part) => equal.get(part.participantId) === BigInt(part.amountMinor),
    );
  } catch {
    return false;
  }
}
/** How a saved expense was shared, as its form shows it. */
function modeOf(
  expense: Pick<
    ExpenseRecord,
    "items" | "splits" | "amountMinor" | "payerId" | "payers"
  >,
  alone: boolean,
): SplitMode {
  if (alone) return "equal";
  const own = expense.items?.filter((item) => item.participantIds.length);
  // Only the amounts are saved. Equal ones open as equal when that keeps them
  // to the cent; older roundings stay as they were typed.
  if (!own?.length) return sharedEqually(expense) ? "equal" : "custom";
  return own.some((item) => item.participantIds.length < expense.splits.length)
    ? "items"
    : "equal";
}
type Source = Omit<Details, "spentOn">;
const nothing: Source = { description: "", what: "" };
/** Name, place and bank data of a saved expense, as its form shows them. */
const sourceOf = (
  expense: Pick<
    ExpenseRecord,
    "description" | "nameAuto" | "place" | "bank" | "spentOn"
  >,
): Source => ({
  description: expense.nameAuto ? "" : expense.description,
  what: expense.nameAuto
    ? boughtIn(
        expense.description,
        { ...expense, bank: expense.bank ?? undefined },
        [],
      )
    : "",
  place: expense.place ?? undefined,
  bank: expense.bank ?? undefined,
});
const itemsOf = (expense: Pick<ExpenseRecord, "items" | "splits">) =>
  draftItems(
    expense.items ?? [],
    expense.splits.map((part) => part.participantId),
  );
export default function ExpenseWorkspace({
  spaceId,
  spaceName,
  personal: loose = false,
  canAdd = false,
  balanceType,
}: {
  spaceId?: string;
  spaceName?: string;
  /** Holds unrelated expenses: each one only lists its own people. */
  personal?: boolean;
  /** May add people to the space. */
  canAdd?: boolean;
  /** Where everything is netted, the payments of everybody are shown. */
  balanceType?: "pair" | "group";
}) {
  const scopedRequest = useSpaceApi(spaceId);
  const api = useCallback(
    <T,>(url: string, init?: RequestInit) =>
      scopedRequest(request<T>, url, init),
    [scopedRequest],
  );
  const pendingScope = spaceId ? (`expenses:${spaceId}` as const) : "expenses";

  const navigation = useTripNavigation();
  const revision = navigation?.revision ?? 0;
  const expireSession = navigation?.expire;
  const [context, setContext] = useState<Context | null>(null),
    [expenses, setExpenses] = useState<ExpenseRecord[]>([]);
  const [summary, setSummary] = useState<Record<
    Currency,
    CurrencySummary
  > | null>(null);
  const [originalTotals, setOriginalTotals] = useState<Record<
    Currency,
    string
  > | null>(null);
  const [loading, setLoading] = useState(true),
    [message, setMessage] = useState(""),
    [fatal, setFatal] = useState("");
  const [unauthorized, setUnauthorized] = useState(false);
  const [source, setSource] = useState(nothing),
    [date, setDate] = useState(""),
    [amount, setAmount] = useState(""),
    [currency, setCurrency] = useState<Currency>("PEN");
  const [payer, setPayer] = useState(""),
    [payers, setPayers] = useState<Paid[]>(),
    [selected, setSelected] = useState<string[]>([]),
    [mode, setMode] = useState<SplitMode>("equal"),
    [items, setItems] = useState<DraftItem[]>([]),
    [fixing, setFixing] = useState(false),
    [parts, setParts] = useState<Record<string, string>>({}),
    [added, setAdded] = useState<string[]>([]);
  const [editing, setEditing] = useState<ExpenseRecord | null>(null),
    [review, setReview] = useState<ExpenseCommand | null>(null),
    [saving, setSaving] = useState(false),
    [uncertain, setUncertain] = useState(false);
  /** Whose part to pay after leaving the form: to choose, or to undo. */
  const [paying, setPaying] = useState<{ undo: string | null } | null>(null),
    [asking, setAsking] = useState(false);
  const [keepDuplicate, setKeepDuplicate] = useState(false);
  const [search, setSearch] = useState(""),
    [filterPayer, setFilterPayer] = useState(""),
    [filterDates, setFilterDates] = useState(anyDate),
    [filterMoney, setFilterMoney] = useState(""),
    [filterType, setFilterType] = useState<"" | "expense" | "payment">("");
  /** The payments of the space; null when they could not be read. */
  const [payments, setPayments] = useState<PaymentMovement[] | null>([]),
    [opened, setOpened] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [expandedExpenses, setExpandedExpenses] = useState<Set<string>>(
    () => new Set(),
  );
  /** Expenses marked to move together, or null outside that choice. */
  const [marked, setMarked] = useState<string[] | null>(null);
  /** An expense of one's own: still only mine, or shared from its form. */
  const [whose, setWhose] = useState<"mine" | "shared">("mine");
  /** Choosing where to keep it once shared, from a space with nobody else. */
  const [placing, setPlacing] = useState<PlaceStep | null>(null),
    [newSpace, setNewSpace] = useState(""),
    [savedIn, setSavedIn] = useState<string | null>(null);
  const group = useShareGroup({
    csrf: context?.csrfToken ?? "",
    onError: invalidate,
    onChange: regroup,
  });
  const loadPeople = useRef(group.load);
  useEffect(() => {
    loadPeople.current = group.load;
  });
  const hints = useHints(editing?.id);
  const operationKey = useRef<string | null>(null);
  /** There is nobody to share it with. */
  const single = context?.participants.length === 1;
  const shareable =
    !!editing &&
    editing.payerId === context?.participantId &&
    (loose || single);
  const alone = shareable
    ? whose === "mine"
    : editing
      ? single || (loose && !editing.ledgerId)
      : single && !(review?.operation === "update" && review.to);
  /** Its people are chosen here; otherwise it already has them. */
  const grouping = shareable && whose === "shared" && isIndividual(editing);
  const custom = mode === "custom";
  const showForm = !!editing || !!review;
  const hasDraft =
    !!editing &&
    (source.description !== sourceOf(editing).description ||
      (source.place ?? "") !== (editing.place ?? "") ||
      JSON.stringify(source.bank) !== JSON.stringify(sourceOf(editing).bank) ||
      date !== editing.spentOn ||
      currency !== editing.currency ||
      payer !== editing.payerId ||
      JSON.stringify(payers ?? null) !==
        JSON.stringify(editing.payers ?? null) ||
      amount !== decimal(editing.amountMinor) ||
      mode !== modeOf(editing, !!alone) ||
      JSON.stringify(items) !== JSON.stringify(itemsOf(editing)) ||
      selected.length !== editing.splits.length ||
      editing.splits.some(
        (part) =>
          !selected.includes(part.participantId) ||
          (custom && parts[part.participantId] !== decimal(part.amountMinor)),
      ));
  function guardNavigation(event: { preventDefault(): void }) {
    if (saving || uncertain || review) {
      event.preventDefault();
      setMessage(
        "Termina la revisión o comprueba la operación pendiente antes de salir.",
      );
    } else if (hasDraft) {
      if (
        !window.confirm(
          "Hay un gasto sin guardar. ¿Quieres descartarlo y salir?",
        )
      )
        event.preventDefault();
      else resetForm();
    }
  }
  useTripNavigationGuard(() => {
    let allowed = true;
    guardNavigation({
      preventDefault() {
        allowed = false;
      },
    });
    return allowed;
  });
  useEffect(() => {
    document
      .getElementById(review ? "expense-window-title" : "expense-description")
      ?.focus();
  }, [editing, review, placing]);
  useEffect(() => {
    if (asking) document.getElementById("expense-window-title")?.focus();
  }, [asking]);
  function invalidate(error: unknown) {
    if (error instanceof ApiError && error.status === 401) {
      setContext(null);
      setExpenses([]);
      setSummary(null);
      setReview(null);
      setUnauthorized(true);
      expireSession?.();
      setFatal(error.message);
      return;
    }
    setMessage(error instanceof Error ? error.message : "No se pudo conectar.");
  }
  /** Without them the expenses are still useful. */
  const readPayments = useCallback(
    () =>
      loose
        ? Promise.resolve([])
        : api<{ context: PaymentContext }>("/api/payments")
            .then(({ context }) => spacePayments(context))
            .catch(() => null),
    [api, loose],
  );
  useEffect(() => {
    let active = true;
    void readPayments().then((list) => {
      if (active) setPayments(list);
    });
    return () => {
      active = false;
    };
  }, [readPayments, revision]);
  useEffect(() => {
    let active = true;
    void api<Context>("/api/session")
      .then(async (ctx) => {
        const [data, pending] = await Promise.all([
          api<{ expenses: ExpenseRecord[] }>("/api/expenses"),
          recoverPending(ctx.csrfToken, window.sessionStorage, pendingScope),
        ]);
        if (!active) return;
        setContext(ctx);
        setExpenses(data.expenses);
        setPayer(ctx.participantId ?? ctx.participants[0]?.id ?? "");
        setDate(new Date().toISOString().slice(0, 10));
        if (pending) {
          // Their names are not among the people of this space.
          if (pending.command.operation === "update" && pending.command.to)
            void loadPeople.current().catch(() => {});
          operationKey.current = pending.key;
          setReview(pending.command);
          setUncertain(true);
          setMessage(
            "Se recuperó una operación pendiente. Reintenta la misma clave para confirmar su resultado sin duplicar.",
          );
          if (pending.command.operation !== "void") {
            const command = pending.command;
            setSource(sourceOf(command));
            setDate(command.spentOn);
            setCurrency(command.currency);
            setPayer(command.payerId);
            setPayers(command.payers ?? undefined);
            setAmount(decimal(command.amountMinor));
            setSelected(command.splits.map((s) => s.participantId));
            setItems(itemsOf(command));
            setMode(modeOf(command, command.splits.length === 1));
            setParts(
              Object.fromEntries(
                command.splits.map((s) => [
                  s.participantId,
                  decimal(s.amountMinor),
                ]),
              ),
            );
          }
        }
        return api<SummaryResponse>("/api/summary").then((data) => {
          if (active) {
            setSummary(data.summary);
            setOriginalTotals(data.originalExpenseTotals ?? null);
          }
        });
      })
      .catch((error) => {
        if (active) {
          setContext(null);
          setExpenses([]);
          const expired = error instanceof ApiError && error.status === 401;
          setUnauthorized(expired);
          if (expired) expireSession?.();
          setFatal(
            error instanceof Error ? error.message : "No se pudo conectar.",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, pendingScope, revision, expireSession]);
  useEffect(() => {
    if (!uncertain && !saving && !hasDraft) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uncertain, saving, hasDraft]);
  const names = new Map(
    [...group.known, ...(context?.participants ?? [])].map((p) => [
      p.id,
      p.displayName,
    ]),
  );
  const name = (id: string) => names.get(id) ?? "Participante";
  const known = context?.participants ?? [];
  const everyone = grouping
    ? [
        ...known.filter((p) => p.id === context?.participantId),
        ...group.ids.flatMap(
          (id) => group.known.find((p) => p.id === id) ?? [],
        ),
      ]
    : [...known];
  if (loose && !grouping)
    everyone.sort(
      (one, other) =>
        Number(other.id === context?.participantId) -
          Number(one.id === context?.participantId) ||
        one.displayName.localeCompare(other.displayName, "es", {
          numeric: true,
        }),
    );
  const taking = (expense: ExpenseRecord) =>
    loose
      ? everyone.filter(
          (p) =>
            isPayer(expense, p.id) ||
            expense.splits.some((part) => part.participantId === p.id),
        )
      : everyone;
  // Whoever is unticked stays in sight, so that it can be undone.
  const formPeople =
    loose && !grouping
      ? everyone.filter(
          (p) =>
            p.id === context?.participantId ||
            isPayer({ payerId: payer, payers }, p.id) ||
            selected.includes(p.id) ||
            added.includes(p.id) ||
            (editing && taking(editing).includes(p)),
        )
      : everyone;
  const others =
    loose && !grouping
      ? everyone.filter(
          (p) => !formPeople.includes(p) && !unnamed(p.displayName),
        )
      : [];
  const everyPayer = loose
    ? everyone.filter((p) => expenses.some((e) => isPayer(e, p.id)))
    : everyone;
  let splits: Split[] = [];
  let splitError = "";
  let totalMinor = "";
  const cents = mainPayer({ payerId: payer, payers });
  let itemized: ExpenseItem[] | null = null;
  try {
    const total = parseMoney(amount);
    totalMinor = total.toString();
    if (items.length) {
      const problem = itemsProblem(items, amount, (minor) =>
        formatMoney(minor, currency),
      );
      if (problem) throw new Error(problem);
      itemized = settledItems(
        mode === "items"
          ? items
          : items.map((item) => ({ ...item, who: "EVERYONE", people: [] })),
        selected,
      );
      if (
        !itemized ||
        (mode === "items" &&
          items.some(
            (item) => !item.extra && !itemPeople(item, selected).length,
          ))
      )
        throw new Error("Falta elegir quién paga algún ítem.");
      // Amounts written by hand do not say who had what.
      if (custom)
        itemized = itemized.map((item) => ({ ...item, participantIds: [] }));
    }
    splits =
      mode === "items" && itemized
        ? validateCustomSplit(total, itemShares(itemized, cents))
        : custom
          ? validateCustomSplit(
              total,
              selected.map((id) => ({
                participantId: id,
                amountMinor: parseMoney(parts[id] ?? ""),
              })),
            )
          : equalSplit(total, selected, cents);
  } catch (error) {
    splitError = error instanceof Error ? error.message : "Revisa el reparto.";
  }
  const splitAmounts = new Map(
    splits.map((part) => [
      part.participantId,
      decimal(part.amountMinor.toString()),
    ]),
  );
  function changeSplitMode(next: SplitMode) {
    setParts(
      next === "custom"
        ? Object.fromEntries(
            (splits.length
              ? splits
              : selected.map((participantId) => ({
                  participantId,
                  amountMinor: 0n,
                }))
            ).map((part) => [
              part.participantId,
              part.amountMinor ? decimal(part.amountMinor.toString()) : "",
            ]),
          )
        : {},
    );
    setMode(next);
  }
  function splitStatus() {
    try {
      const total = parseMoney(amount);
      if (!selected.length) return "Selecciona al menos una persona.";
      const assigned = selected.reduce(
        (sum, id) => sum + parseMoney(parts[id] ?? ""),
        0n,
      );
      const difference = total - assigned;
      if (!difference)
        return `Reparto completo: ${formatMoney(total, currency)}`;
      return (
        (difference > 0n
          ? "Falta repartir: "
          : "El reparto excede el gasto en: ") +
        formatMoney(difference < 0n ? -difference : difference, currency)
      );
    } catch {
      return "Introduce importes válidos para repartir el total exacto.";
    }
  }
  const actor = context && {
    ...context,
    participants: [...context.participants, ...(grouping ? everyone : [])],
  };
  function regroup(ids: string[], renamed?: [string, string]) {
    const me = context?.participantId ?? "";
    const now = (id: string) => (id === renamed?.[0] ? renamed[1] : id);
    const kept = selected.map(now).filter((id) => ids.includes(id));
    const before = group.ids.map(now);
    setSelected([
      ...(selected.includes(me) ? [me] : []),
      ...ids.filter((id) => kept.includes(id) || !before.includes(id)),
    ]);
    setParts((current) =>
      Object.fromEntries(
        Object.entries(current).map(([id, part]) => [now(id), part]),
      ),
    );
    setItems((current) =>
      current.map((item) => ({ ...item, people: item.people.map(now) })),
    );
    // Whoever is no longer in it did not pay either.
    const here = (id: string) => id === me || ids.includes(id);
    if (!here(now(payer))) setPayer(me);
    else setPayer(now(payer));
    setPayers(
      payers?.every((one) => here(now(one.participantId)))
        ? payers.map((one) => ({
            ...one,
            participantId: now(one.participantId),
          }))
        : undefined,
    );
    setMessage("");
  }
  /** Only mine, or shared with whoever is chosen. */
  function share(next: "mine" | "shared") {
    if (!editing || next === whose) return;
    setWhose(next);
    setMessage("");
    if (next === "shared") {
      if (!isIndividual(editing)) return fill(editing);
      if (group.ids.length)
        return setSelected([context?.participantId ?? "", ...group.ids]);
      return group.start(() => setWhose("mine"));
    }
    const me = context?.participantId ?? "";
    setPayer(me);
    setPayers(undefined);
    setSelected([me]);
    setParts({});
    setMode("equal");
    setItems((current) =>
      current.map((item) => ({ ...item, who: "EVERYONE", people: [] })),
    );
  }
  function resetForm() {
    group.reset();
    setWhose("mine");
    setPlacing(null);
    setNewSpace("");
    setEditing(null);
    setSource(nothing);
    setAmount("");
    setSelected([]);
    setAdded([]);
    setParts({});
    setMode("equal");
    setItems([]);
    setFixing(false);
    setReview(null);
    setPaying(null);
    setAsking(false);
    setUncertain(false);
    operationKey.current = null;
    setPayer(context?.participantId ?? context?.participants[0]?.id ?? "");
  }
  function prepare(event: FormEvent) {
    event.preventDefault();
    setPaying(null);
    toReview();
  }
  function toReview() {
    setAsking(false);
    setMessage("");
    setKeepDuplicate(false);
    const unpaid = alone
      ? ""
      : payersProblem(
          payers,
          totalMinor,
          currency,
          (id) => !!actor && canActFor(actor, id),
        );
    if (splitError || unpaid || !date || !payer) {
      setMessage(splitError || unpaid || "Completa todos los campos.");
      return;
    }
    if (
      grouping &&
      isIndividual({ payerId: payer, payers, splits }) &&
      payer === context?.participantId
    ) {
      setMessage(
        "Marca al menos a otra persona, o elige «Solo mío» si no se reparte.",
      );
      return;
    }
    const place = source.place?.trim();
    const auto = !source.description.trim();
    const fields = {
      payerId: payer,
      ...(payers || editing?.payers ? { payers: payers ?? null } : {}),
      description: nameOf({ ...source, spentOn: date }, hints),
      ...(auto || editing?.nameAuto ? { nameAuto: auto } : {}),
      ...(place || editing?.place ? { place: place || null } : {}),
      // Whoever cannot read the bank data does not touch it.
      ...(source.bank || editing?.bank
        ? { bank: cleanBank(source.bank) ?? null }
        : {}),
      spentOn: date,
      amountMinor: parseMoney(amount).toString(),
      currency,
      splits: splits.map((s) => ({
        ...s,
        amountMinor: s.amountMinor.toString(),
      })),
      ...(itemized ? { items: itemized } : {}),
    };
    setReview(
      editing
        ? {
            operation: "update",
            id: editing.id,
            expectedVersion: editing.version,
            ...fields,
            // In a space with nobody else, where to keep it is asked next.
            ...(grouping && loose && !editing.ledgerId
              ? { to: { place: "personal" as const } }
              : {}),
          }
        : { operation: "create", ...fields },
    );
    operationKey.current = crypto.randomUUID();
  }
  function backToForm() {
    if (saving || uncertain) return;
    setReview(null);
    setPlacing(null);
    setPaying(null);
    setMessage("");
    operationKey.current = null;
    try {
      forgetPending(window.sessionStorage, pendingScope);
    } catch {}
  }
  function backFromAsking() {
    setAsking(false);
    setPaying(null);
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>("dialog [data-pay]")?.focus(),
    );
  }
  function closeWindow() {
    if (saving || uncertain) return;
    if (asking) return backFromAsking();
    if (review && editing) return backToForm();
    if (
      hasDraft &&
      !window.confirm("Hay cambios sin guardar. ¿Quieres descartarlos?")
    )
      return;
    backToForm();
    resetForm();
  }
  function edit(expense: ExpenseRecord) {
    if (review) return;
    group.reset();
    setSavedIn(null);
    setWhose(isIndividual(expense) ? "mine" : "shared");
    setEditing(expense);
    setSource(sourceOf(expense));
    setDate(expense.spentOn);
    setCurrency(expense.currency);
    setAmount(decimal(expense.amountMinor));
    setFixing(false);
    setMessage("");
    fill(expense);
  }
  /** Who paid it and how it is shared, as it is saved. */
  function fill(expense: ExpenseRecord) {
    setAdded([]);
    setPayer(expense.payerId);
    setPayers(expense.payers ?? undefined);
    setSelected(expense.splits.map((s) => s.participantId));
    setMode(
      modeOf(
        expense,
        context?.participants.length === 1 || (loose && !expense.ledgerId),
      ),
    );
    setItems(itemsOf(expense));
    setParts(
      Object.fromEntries(
        expense.splits.map((s) => [s.participantId, decimal(s.amountMinor)]),
      ),
    );
  }
  // Asked for from the detail of the month.
  useEffect(() => {
    if (loading || !context) return;
    const asked = new URLSearchParams(window.location.search);
    const target = asked.get("editar") ?? asked.get("anular");
    if (!target) return;
    window.history.replaceState(null, "", window.location.pathname);
    const expense = expenses.find((e) => e.id === target);
    if (!expense || review || !canActFor(context, expense.payerId)) return;
    void Promise.resolve().then(() =>
      asked.has("editar") ? edit(expense) : askVoid(expense),
    );
  });
  function askVoid(e: ExpenseRecord) {
    setReview({ operation: "void", id: e.id, expectedVersion: e.version });
    operationKey.current = crypto.randomUUID();
    setMessage("");
  }
  async function save(command = review) {
    if (!command || !context || saving || !operationKey.current) return;
    const to = command.operation === "update" ? command.to : undefined;
    setSaving(true);
    setMessage("");
    let attempted = false;
    try {
      await rememberPending(
        { key: operationKey.current, command },
        context.csrfToken,
        window.sessionStorage,
        pendingScope,
      );
      attempted = true;
      const result = await api<{
        expense: ExpenseRecord;
        spaceId?: string;
      }>("/api/expenses", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": context.csrfToken,
          "Idempotency-Key": operationKey.current,
        },
        body: JSON.stringify(command),
      });
      const elsewhere = !!to && result.spaceId !== spaceId;
      setExpenses((current) => {
        const rest = current.filter(
          (e) =>
            e.id !== result.expense.id &&
            (command.operation === "create" || e.id !== command.id),
        );
        if (result.expense.state === "voided" || elsewhere) return rest;
        // Its place by date: an edited one stays, a new one opens its day.
        const { id, spentOn } = result.expense;
        const at = current.findIndex((e) => e.id === id);
        const place =
          current[at]?.spentOn === spentOn
            ? at
            : rest.findIndex((e) => e.spentOn <= spentOn);
        if (place < 0) return [...rest, result.expense];
        return [...rest.slice(0, place), result.expense, ...rest.slice(place)];
      });
      try {
        forgetPending(window.sessionStorage, pendingScope);
      } catch {}
      setSummary(null);
      resetForm();
      setMessage(
        !elsewhere
          ? "Gasto guardado."
          : to.place === "new"
            ? `Gasto guardado en ${to.name}.`
            : "Gasto guardado en tu Personal.",
      );
      setSavedIn(elsewhere ? (result.spaceId ?? null) : null);
      // The space has new people: everything on the page reads them.
      if (to?.place === "add") navigation?.refresh?.();
      if (result.expense.state === "voided") {
        try {
          const data = await api<SummaryResponse>("/api/summary");
          setSummary(data.summary);
          setOriginalTotals(data.originalExpenseTotals ?? null);
        } catch (error) {
          invalidate(error);
        }
      } else {
        // The list also says what was settled, which the answer does not.
        const fresh = (await shared.reload())?.find(
          (e) => e.id === result.expense.id,
        );
        if (paying && fresh) startPaying(fresh, paying.undo);
      }
    } catch (error) {
      if (!attempted) {
        setMessage(
          "No se pudo preparar la recuperación privada. No se envió esta solicitud.",
        );
      } else if (!(error instanceof ApiError) || error.status >= 500) {
        setUncertain(true);
        setPlacing(null);
        setMessage(
          "No se confirmó el resultado. Reintenta la misma operación para evitar duplicados.",
        );
      } else {
        if (!uncertain || error.code === "STALE_VERSION") {
          try {
            forgetPending(window.sessionStorage, pendingScope);
          } catch {}
          if (error.code === "STALE_VERSION") {
            setUncertain(false);
            resetForm();
            operationKey.current = null;
            try {
              const latest = await api<{ expenses: ExpenseRecord[] }>(
                "/api/expenses",
              );
              setExpenses(latest.expenses);
            } catch {}
          }
        }
        invalidate(error);
      }
    } finally {
      setSaving(false);
    }
  }
  const normalized = (value: string) =>
    value
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim()
      .toLocaleLowerCase("es")
      .replace(/\s+/g, " ");
  const duplicates =
    review && review.operation !== "void"
      ? expenses.filter(
          (e) =>
            e.id !== ("id" in review ? review.id : null) &&
            e.spentOn === review.spentOn &&
            e.currency === review.currency &&
            e.amountMinor === review.amountMinor &&
            normalized(e.description) === normalized(review.description),
        )
      : [];
  const activeFilters = [
    search,
    filterPayer,
    filterDates.from || filterDates.to,
    filterMoney,
    filterType,
  ].filter(Boolean).length;
  const filtered = expenses.filter(
    (e) =>
      (!search ||
        searchable(e)
          .toLocaleLowerCase("es")
          .includes(search.toLocaleLowerCase("es"))) &&
      (!filterPayer || isPayer(e, filterPayer)) &&
      inRange(e.spentOn, filterDates) &&
      (!filterMoney || e.currency === filterMoney) &&
      filterType !== "payment",
  );
  const readers = [context?.participantId ?? null];
  /** One's own; everybody's where all the balances are netted together. */
  const visiblePayments = (payments ?? []).filter(
    ({ people }) =>
      balanceType === "group" ||
      (!!context && people.some((id) => canActFor(context, id))),
  );
  const shownPayments = marked
    ? []
    : visiblePayments.filter(
        (one) =>
          (!search ||
            paymentTitle(one, readers, name)
              .toLocaleLowerCase("es")
              .includes(search.toLocaleLowerCase("es"))) &&
          (!filterPayer || one.senderId === filterPayer) &&
          inRange(one.date ?? "", filterDates) &&
          (!filterMoney || one.currency === filterMoney) &&
          filterType !== "expense",
      );
  const movements = merge(
    filtered.map((expense) => ({
      kind: "expense" as const,
      expense,
      date: expense.spentOn,
      createdAt: expense.createdAt ?? null,
    })),
    shownPayments,
  );
  const everything = expenses.length + (marked ? 0 : visiblePayments.length);
  const openedPayment =
    visiblePayments.find((one) => one.key === opened) ?? null;
  function openPayment(payment: PaymentMovement) {
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setOpened(payment.key);
  }
  const divided = filtered.filter((e) => !isIndividual(e));
  const allRepartosOpen =
    divided.length > 0 && divided.every((e) => expandedExpenses.has(e.id));
  function toggleReparto(id: string) {
    setExpandedExpenses((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function toggleAllRepartos() {
    setExpandedExpenses((current) => {
      const next = new Set(current);
      const close = divided.every((e) => current.has(e.id));
      for (const e of divided) {
        if (close) next.delete(e.id);
        else next.add(e.id);
      }
      return next;
    });
  }
  const shared = {
    csrfToken: context?.csrfToken ?? "",
    name,
    reload: async () => {
      try {
        const [data, totals, paid] = await Promise.all([
          api<{ expenses: ExpenseRecord[] }>("/api/expenses"),
          api<SummaryResponse>("/api/summary"),
          readPayments(),
        ]);
        setPayments(paid);
        setExpenses(data.expenses);
        setSummary(totals.summary);
        setOriginalTotals(totals.originalExpenseTotals ?? null);
        return data.expenses;
      } catch (error) {
        invalidate(error);
      }
    },
  };
  const payFor = usePayFor(shared);
  const me = context?.participantId ?? null;
  const openSplits = useOpenSplits(expenses);
  /** The saved expense may no longer allow what was asked in its form. */
  function startPaying(expense: ExpenseRecord, undo: string | null) {
    if (undo === null) {
      if (payable(expense, me).length) payFor.pick(expense, me);
    } else if (
      expense.covers?.some(
        (one) => one.participantId === undo && one.byId === me,
      )
    )
      payFor.choose({ expense, person: undo, undo: true });
  }
  /** It works on the saved expense, so the form is settled first. */
  function payFromForm(expense: ExpenseRecord, undo: string | null) {
    setMessage("");
    if (hasDraft) {
      setPaying({ undo });
      setAsking(true);
      return;
    }
    resetForm();
    startPaying(expense, undo);
  }
  const move = useMove({
    ...shared,
    reload: async () => {
      setMarked(null);
      await shared.reload();
    },
    focus: "list-title",
    onSplit: (expense) => {
      setMarked(null);
      edit(expense);
    },
  });
  if (loading)
    return (
      <main>
        <h1>{spaceName ?? "Gastos del espacio"}</h1>
        <p role="status">Cargando tu sesión…</p>
      </main>
    );
  if (unauthorized) return <PinLogin />;
  if (fatal || !context)
    return (
      <main>
        <h1>Acceso privado</h1>
        <p role="alert">{fatal || "Ingresa con tu PIN."}</p>
        <p>Ingresa con tu PIN para consultar e ingresar gastos.</p>
        <Link href="/simulador">Probar el simulador de reparto</Link>
      </main>
    );
  /** Only my part of what is shared. */
  const ownTotal = (currency: Currency) =>
    expenses.reduce(
      (sum, e) =>
        e.currency === currency ? sum + shareOf(e, context.participantId) : sum,
      0n,
    );
  const canManage = (e: ExpenseRecord) => canActFor(context, e.payerId);
  const payerName = (id: string) => (id === me ? "Tú" : name(id));
  /** Empty when the reader has no part in it. */
  const ownPart = (e: ExpenseRecord) =>
    me && shareOf(e, me) > 0n ? formatMoney(shareOf(e, me), e.currency) : "";
  const from = spaceName ?? "este espacio";
  /** Somebody already paid their part, or pays the part of another. */
  const begun = !!(editing?.settled?.length || editing?.covers?.length);
  const undecided = grouping && !loose && !uncertain;
  const placePeople: PlacePerson[] = everyone
    .filter(
      (p) =>
        review?.operation === "update" &&
        (isPayer(review, p.id) ||
          review.splits.some((part) => part.participantId === p.id)),
    )
    .map((p) => ({
      id: p.id,
      name: p.displayName,
      me: p.id === me,
      inside: p.id === me,
      uses: !p.managed,
    }));
  function saveIn(place: Place, command: ExpenseCommand) {
    if (command.operation !== "update") return;
    const next: ExpenseCommand = {
      ...command,
      to: place === "new" ? { place, name: newSpace.trim() } : { place },
    };
    operationKey.current = crypto.randomUUID();
    setReview(next);
    void save(next);
  }
  const chosen = expenses.filter((e) => marked?.includes(e.id));
  const startMove = (list: ExpenseRecord[]) => {
    setMessage("");
    move.choose({
      expenses: list,
      from,
      balances: list[0].ledgerId
        ? `/espacios/${list[0].ledgerId}/pagos`
        : loose || !spaceId
          ? "/"
          : `/espacios/${spaceId}/pagos`,
    });
  };
  /** Why an expense cannot be marked; the server decides again when moving. */
  const unmovable = (e: ExpenseRecord) =>
    !canManage(e)
      ? `Solo ${name(e.payerId)} puede moverlo`
      : e.settled?.length
        ? "Ya se liquidó una parte"
        : "";
  const marker = (e: ExpenseRecord) => (
    <input
      type="checkbox"
      className="expense-marker"
      aria-label={`Elegir ${e.description}`}
      checked={!!marked?.includes(e.id)}
      disabled={
        !!unmovable(e) || (chosen.length >= 50 && !marked?.includes(e.id))
      }
      onChange={(event) => {
        const on = event.target.checked;
        setMarked((current) =>
          on
            ? [...(current ?? []), e.id]
            : (current ?? []).filter((id) => id !== e.id),
        );
      }}
    />
  );
  const shareAmount = (e: ExpenseRecord, participantId: string) => {
    const split = e.splits.find((s) => s.participantId === participantId);
    return split ? decimal(split.amountMinor) : "No participa";
  };
  const partNote = (e: ExpenseRecord, participantId: string) => (
    <PartNote
      expense={e}
      person={participantId}
      me={context.participantId}
      name={name}
      disabled={!!review}
      onChoose={payFor.choose}
    />
  );
  const payingNote = (
    e: ExpenseRecord,
    onUndo: (request: PayRequest) => void = payFor.choose,
  ) => (
    <PayingNote
      expense={e}
      me={me}
      name={name}
      disabled={!!review}
      onUndo={onUndo}
    />
  );
  const repartoToggle = (e: ExpenseRecord, mobile = false) => {
    const open = expandedExpenses.has(e.id);
    return (
      <button
        type="button"
        className="expense-reparto-toggle"
        aria-label={`${open ? "Ocultar" : "Mostrar"} reparto de ${e.description}`}
        aria-expanded={open}
        aria-controls={`expense-reparto-${mobile ? "mobile" : "desktop"}-${e.id}`}
        onClick={() => toggleReparto(e.id)}
      >
        {open ? (
          <CaretDownIcon size={18} aria-hidden="true" />
        ) : (
          <CaretRightIcon size={18} aria-hidden="true" />
        )}
        {mobile ? (
          <span>{open ? "Ocultar reparto" : "Mostrar reparto"}</span>
        ) : null}
      </button>
    );
  };
  const expenseActions = (e: ExpenseRecord) =>
    openSplits[e.id] && e.payerId === me ? (
      <div className="actions">
        <SplitLink expense={e} split={openSplits[e.id]} />
      </div>
    ) : canManage(e) || e.ledgerId || payable(e, me).length ? (
      <div className="actions">
        {canManage(e) ? (
          <>
            <button disabled={!!review} onClick={() => edit(e)}>
              Editar
            </button>
            <button disabled={!!review} onClick={() => askVoid(e)}>
              Anular
            </button>
            {spaceId ? (
              <button disabled={!!review} onClick={() => startMove([e])}>
                Mover
              </button>
            ) : null}
            {invitable(e, me) ? <SplitLink expense={e} /> : null}
          </>
        ) : null}
        {e.ledgerId ? (
          <Link
            href={`/espacios/${e.ledgerId}/pagos`}
            aria-label={`Saldos de ${e.description}`}
          >
            Saldos
          </Link>
        ) : null}
        <PayButton
          expense={e}
          me={me}
          disabled={!!review}
          onPick={(expense) => {
            setMessage("");
            payFor.pick(expense, me);
          }}
        />
      </div>
    ) : null;

  const itemLines = (e: Pick<ExpenseRecord, "items" | "splits">) => (
    <SavedItems expense={e} name={name} />
  );
  /** Without a split to unfold, the items go with the expense. */
  const ownItems = (e: ExpenseRecord) =>
    marked || !isIndividual(e) ? null : (
      <div className="expense-own-items">{itemLines(e)}</div>
    );
  return (
    <main className="expense-list-page">
      <p
        role="status"
        className={message && !showForm ? "notice" : "home-feedback"}
      >
        {showForm ? "" : message}
        {savedIn && !showForm ? (
          <>
            {" "}
            <Link href={`/espacios/${savedIn}`}>Ver el gasto</Link>
          </>
        ) : null}
      </p>
      {payFor.view}
      {move.view}
      {showForm ? (
        <ExpenseWindow title="expense-window-title">
          <div className={`${styles.panel} ${styles.window}`}>
            <div className={styles.head}>
              <h2 id="expense-window-title" tabIndex={-1}>
                {placing
                  ? placeTitle(placing, placePeople, from)
                  : asking
                    ? "Tienes cambios sin guardar"
                    : review?.operation === "void"
                      ? "Confirmar anulación"
                      : review
                        ? editing || review.operation === "update"
                          ? "Confirmar cambios"
                          : "Confirmar gasto"
                        : "Editar gasto"}
              </h2>
              <button
                type="button"
                className={styles.close}
                data-close
                aria-label="Cerrar"
                title="Cerrar"
                disabled={saving || uncertain}
                onClick={closeWindow}
              >
                <XIcon size={22} aria-hidden="true" />
              </button>
            </div>
            {message ? (
              <p role="alert" className={styles.missing}>
                {message}
              </p>
            ) : null}
            {placing && review?.operation === "update" ? (
              <div
                className={`${split.sheet} ${split.plain} ${styles.placing}`}
              >
                <SavePlace
                  step={placing}
                  people={placePeople}
                  space={{ name: from, canAdd, expenses: expenses.length }}
                  description={review.description}
                  unnamed={placePeople.some((one) => unnamed(one.name))}
                  busy={saving}
                  name={newSpace}
                  owing={debtsOf(review).map((debt) => (
                    <p key={debt.from + debt.to} className={split.row}>
                      <span>
                        {name(debt.from)} le debe a {name(debt.to)}
                      </span>
                      <span>
                        {formatMoney(debt.amountMinor, review.currency)}
                      </span>
                    </p>
                  ))}
                  split={
                    <>
                      <h3>Reparto</h3>
                      <ul className={split.people}>
                        {placePeople.flatMap((person) =>
                          review.splits
                            .filter((part) => part.participantId === person.id)
                            .map((part) => (
                              <PersonLine
                                key={person.id}
                                name={
                                  person.me
                                    ? `${person.name} (tú)`
                                    : person.name
                                }
                                amount={formatMoney(
                                  BigInt(part.amountMinor),
                                  review.currency,
                                )}
                              />
                            )),
                        )}
                      </ul>
                      <button
                        type="button"
                        className={split.link}
                        onClick={() => setPlacing(null)}
                      >
                        Volver al reparto
                      </button>
                    </>
                  }
                  onStep={(step) => {
                    setMessage("");
                    setPlacing(step);
                  }}
                  onName={setNewSpace}
                  onSave={(place) => saveIn(place, review)}
                />
              </div>
            ) : asking ? (
              <>
                <p>
                  Pagar por otra persona usa el gasto ya guardado. Si guardas
                  tus cambios, esa ventana se abrirá después.
                </p>
                <div className={`${styles.actions} ${styles.sticky}`}>
                  <button
                    type="button"
                    className={styles.secondary}
                    onClick={() => {
                      const undo = paying?.undo ?? null;
                      const saved = editing!;
                      resetForm();
                      startPaying(saved, undo);
                    }}
                  >
                    Descartarlos y continuar
                  </button>
                  <button
                    type="button"
                    className={styles.primary}
                    onClick={toReview}
                  >
                    Revisar y guardar
                  </button>
                </div>
              </>
            ) : review ? (
              <>
                {review.operation === "void" ? (
                  <p>
                    Se anulará el gasto «
                    {expenses.find((e) => e.id === review.id)?.description}». Su
                    historial se conserva.
                  </p>
                ) : (
                  <div className={styles.drafts}>
                    <ul>
                      <li>
                        <strong>
                          <span>{review.description}</span>
                          <span>
                            {formatMoney(
                              BigInt(review.amountMinor),
                              review.currency,
                            )}
                          </span>
                        </strong>
                        <span>
                          {review.spentOn.split("-").reverse().join("/")} ·
                          Pagado por {payerNames(review, name)}
                          {placeBeyond(review.description, review.place)
                            ? ` · ${review.place}`
                            : ""}
                        </span>
                      </li>
                    </ul>
                    {review.payers && !alone ? (
                      <WhoOwes
                        expense={review}
                        currency={review.currency}
                        me={context.participantId}
                        name={name}
                        order={everyone.map((p) => p.id)}
                      />
                    ) : alone ? null : (
                      <ul className={styles.shares}>
                        {[
                          ...everyone.flatMap((p) =>
                            review.splits.filter(
                              (s) => s.participantId === p.id,
                            ),
                          ),
                          // A recovered one may name people of another space.
                          ...review.splits.filter(
                            (s) =>
                              !everyone.some((p) => p.id === s.participantId),
                          ),
                        ].map((s) => (
                          <li key={s.participantId}>
                            <span>{name(s.participantId)}</span>
                            <span>
                              {formatMoney(
                                BigInt(s.amountMinor),
                                review.currency,
                              )}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {itemLines(review)}
                  </div>
                )}
                {duplicates.length && !uncertain ? (
                  <label className={styles.check}>
                    <input
                      type="checkbox"
                      checked={keepDuplicate}
                      onChange={(e) => setKeepDuplicate(e.target.checked)}
                    />
                    Hay {duplicates.length} gasto(s) con la misma fecha,
                    importe, moneda y nombre. He revisado la coincidencia y
                    quiero conservar ambos.
                  </label>
                ) : null}
                <div className={`${styles.actions} ${styles.sticky}`}>
                  <button
                    type="button"
                    className={styles.secondary}
                    onClick={backToForm}
                    disabled={saving || uncertain}
                  >
                    Volver
                  </button>
                  <button
                    type="button"
                    className={styles.primary}
                    onClick={() =>
                      undecided ? setPlacing("where") : void save()
                    }
                    disabled={
                      saving ||
                      (!uncertain && duplicates.length > 0 && !keepDuplicate)
                    }
                  >
                    {saving
                      ? "Guardando…"
                      : uncertain
                        ? "Reintentar la misma operación"
                        : undecided
                          ? "Elegir dónde guardarlo"
                          : "Confirmar"}
                  </button>
                </div>
              </>
            ) : (
              <form className={styles.main} onSubmit={prepare}>
                {shareable ? (
                  <>
                    <fieldset className={styles.whose}>
                      <legend>¿De quién es el gasto?</legend>
                      {(
                        [
                          ["mine", "Solo mío"],
                          ["shared", "Repartir con otras personas"],
                        ] as const
                      ).map(([value, text]) => (
                        <label key={value}>
                          <input
                            type="radio"
                            name="edit-whose"
                            checked={whose === value}
                            disabled={value === "mine" && begun}
                            onChange={() => share(value)}
                          />
                          {text}
                        </label>
                      ))}
                    </fieldset>
                    {begun ? (
                      <p>
                        No puede volver a ser solo tuyo: ya hay partes pagadas.
                      </p>
                    ) : null}
                    {grouping ? (
                      <LoosePeople
                        people={group.known}
                        chosen={group.ids}
                        disabled={false}
                        count={group.count}
                        onCount={group.changeCount}
                        onName={(id, name) =>
                          group.rename(id, name, context.participantId ?? "")
                        }
                      />
                    ) : null}
                  </>
                ) : null}
                <div className={styles.fields}>
                  <DetailsFields
                    details={{ ...source, spentOn: date }}
                    hints={hints}
                    nameId="expense-description"
                    onChange={(values) =>
                      setSource((current) => ({ ...current, ...values }))
                    }
                  />
                  <label>
                    Importe
                    <input
                      inputMode="decimal"
                      value={amount}
                      maxLength={15}
                      required
                      onChange={(e) => setAmount(e.target.value)}
                      aria-invalid={!!amount && !!splitError}
                      aria-describedby="expense-split-error"
                    />
                  </label>
                  <label>
                    Moneda
                    <select
                      aria-label="Moneda"
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value as Currency)}
                    >
                      <option value="PEN">PEN · Soles</option>
                      <option value="USD">USD · Dólares</option>
                    </select>
                  </label>
                  <label>
                    Fecha
                    <input
                      type="date"
                      min="2000-01-01"
                      max="2100-12-31"
                      value={date}
                      required
                      onChange={(e) => setDate(e.target.value)}
                    />
                  </label>
                  {alone ? null : (
                    <PaidBy
                      people={formPeople}
                      me={context.participantId}
                      canAct={(id) => !!actor && canActFor(actor, id)}
                      value={{ payerId: payer, payers }}
                      total={totalMinor}
                      currency={currency}
                      onChange={(next) => {
                        setPayer(next.payerId);
                        setPayers(next.payers);
                      }}
                    />
                  )}
                  <label hidden={alone} className={styles.wide}>
                    Tipo de reparto
                    <select
                      aria-label="Tipo de reparto"
                      value={mode}
                      onChange={(e) =>
                        changeSplitMode(e.target.value as SplitMode)
                      }
                    >
                      <option value="equal">Partes iguales</option>
                      {items.length ? (
                        <option value="items">Por ítem</option>
                      ) : null}
                      <option value="custom">Personalizado</option>
                    </select>
                  </label>
                </div>
                <BankData
                  bank={source.bank}
                  onChange={(bank) =>
                    setSource((current) => ({ ...current, bank }))
                  }
                />
                {alone ? null : (
                  <fieldset className={styles.shareList}>
                    <legend>Repartir entre</legend>
                    <label className={styles.person}>
                      <input
                        type="checkbox"
                        aria-label="Seleccionar todos"
                        checked={selected.length === formPeople.length}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked ? formPeople.map((p) => p.id) : [],
                          )
                        }
                      />
                      Todos
                    </label>
                    {formPeople.map((p) => (
                      <div className={styles.person} key={p.id}>
                        <label>
                          <input
                            type="checkbox"
                            checked={selected.includes(p.id)}
                            onChange={(e) =>
                              setSelected((current) =>
                                e.target.checked
                                  ? [...current, p.id]
                                  : current.filter((id) => id !== p.id),
                              )
                            }
                          />
                          {p.displayName}
                        </label>
                        <input
                          aria-label={`Parte de ${p.displayName}`}
                          inputMode="decimal"
                          maxLength={15}
                          readOnly={!custom}
                          disabled={!selected.includes(p.id)}
                          value={
                            custom
                              ? (parts[p.id] ?? "")
                              : (splitAmounts.get(p.id) ?? "")
                          }
                          onChange={(e) =>
                            setParts((current) => ({
                              ...current,
                              [p.id]: e.target.value,
                            }))
                          }
                        />
                      </div>
                    ))}
                    {others.length ? (
                      <select
                        aria-label="Agregar a otra persona"
                        value=""
                        onChange={(e) => {
                          const id = e.target.value;
                          setAdded((current) => [...current, id]);
                          setSelected((current) => [...current, id]);
                        }}
                      >
                        <option value="">Agregar a otra persona</option>
                        {others.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.displayName}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </fieldset>
                )}
                {items.length ? (
                  <section
                    className={guide.payers}
                    aria-label="Ítems del gasto"
                  >
                    {fixing || (mode === "items" && !alone) ? null : (
                      <h3>Ítems</h3>
                    )}
                    {fixing ? (
                      <>
                        <h3>Corrige los ítems</h3>
                        <ItemFields items={items} onChange={setItems} />
                      </>
                    ) : mode === "items" ? (
                      <ItemPayers
                        items={items}
                        everyone={formPeople
                          .map((p) => p.id)
                          .filter((id) => selected.includes(id))}
                        name={name}
                        format={(minor) => formatMoney(minor, currency)}
                        title="¿Quién paga cada ítem?"
                        note="Toca un ítem para elegir sus personas."
                        onChange={setItems}
                      />
                    ) : (
                      <ItemList items={items} />
                    )}
                    <div className={styles.extras}>
                      <button
                        type="button"
                        className={styles.link}
                        onClick={() => setFixing(!fixing)}
                      >
                        {fixing ? "Terminar de corregir" : "Corregir ítems"}
                      </button>
                      <button
                        type="button"
                        className={styles.link}
                        onClick={() => {
                          if (mode === "items") changeSplitMode("custom");
                          setItems([]);
                          setFixing(false);
                        }}
                      >
                        Quitar los ítems y dejar solo el total
                      </button>
                    </div>
                  </section>
                ) : null}
                {editing &&
                !alone &&
                (payable(editing, me).length ||
                  editing.covers?.some((one) => one.byId === me)) ? (
                  <section
                    className={styles.payFor}
                    aria-label="Pagar por otra persona"
                  >
                    {payingNote(editing, ({ expense, person }) =>
                      payFromForm(expense, person),
                    )}
                    {editing.covers?.some((one) => one.byId === me) ? null : (
                      <p>¿Pagas la parte de alguien?</p>
                    )}
                    <PayButton
                      expense={editing}
                      me={me}
                      onPick={(expense) => payFromForm(expense, null)}
                    />
                  </section>
                ) : null}
                <p
                  id="expense-split-error"
                  role="status"
                  className={splitError ? styles.missing : undefined}
                >
                  {alone || !custom || items.length
                    ? splitError
                    : splitStatus()}
                </p>
                <div className={`${styles.actions} ${styles.sticky}`}>
                  <button
                    type="button"
                    className={styles.secondary}
                    onClick={closeWindow}
                  >
                    Cancelar edición
                  </button>
                  <button
                    type="submit"
                    className={styles.primary}
                    disabled={!!splitError || (grouping && group.adjusting)}
                  >
                    Revisar antes de guardar
                  </button>
                </div>
              </form>
            )}
          </div>
        </ExpenseWindow>
      ) : null}
      <section
        className="settlement home-movements"
        aria-labelledby="list-title"
      >
        <div className="expense-list-heading">
          <h2 id="list-title" tabIndex={-1}>
            {marked
              ? "Elige los gastos"
              : loose
                ? "Gastos registrados"
                : "Movimientos"}
          </h2>
          <span className="expense-list-count">
            {loose || marked
              ? `${filtered.length} ${filtered.length === 1 ? "gasto" : "gastos"}`
              : movements.length < everything
                ? `${movements.length} de ${everything}`
                : `${everything} ${everything === 1 ? "movimiento" : "movimientos"}`}
          </span>
          <button
            type="button"
            className="expense-repartos-all"
            hidden={!!marked || (!divided.length && !!filtered.length)}
            disabled={!filtered.length}
            onClick={toggleAllRepartos}
          >
            {allRepartosOpen ? (
              <CaretDoubleUpIcon size={20} aria-hidden="true" />
            ) : (
              <CaretDoubleDownIcon size={20} aria-hidden="true" />
            )}
            {allRepartosOpen ? "Ocultar repartos" : "Mostrar repartos"}
          </button>
          {marked ? (
            <div className="move-bar">
              <strong role="status">
                {chosen.length
                  ? `${chosen.length} ${chosen.length === 1 ? "gasto" : "gastos"} · ${selectionTotal(chosen).replaceAll("/ ", "/\u00a0")}`
                  : "Ninguno elegido"}
              </strong>
              <button
                type="button"
                className="move-cancel"
                onClick={() => {
                  setMarked(null);
                  requestAnimationFrame(() =>
                    document.getElementById("move-several")?.focus(),
                  );
                }}
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!chosen.length}
                onClick={() => startMove(chosen)}
              >
                Mover
              </button>
            </div>
          ) : spaceId && expenses.filter((e) => !unmovable(e)).length > 1 ? (
            <button
              type="button"
              id="move-several"
              className="expense-repartos-all"
              disabled={!!review}
              onClick={() => {
                move.clear();
                setMarked([]);
                document
                  .getElementById("list-title")
                  ?.focus({ preventScroll: true });
              }}
            >
              Mover varios
            </button>
          ) : null}
        </div>
        <details className="home-filter-panel">
          <summary aria-label="Buscar y filtrar" title="Buscar y filtrar">
            <FunnelIcon size={21} aria-hidden="true" />
            {activeFilters ? (
              <span className="home-filter-count">
                <span className="sr-only">Filtros activos: </span>
                {activeFilters}
              </span>
            ) : null}
          </summary>
          {loose || marked ? null : (
            <fieldset className={typeFilter}>
              <legend>Mostrar</legend>
              {(
                [
                  ["", "Todos"],
                  ["expense", "Gastos"],
                  ["payment", "Pagos"],
                ] as const
              ).map(([value, label]) => (
                <label key={value}>
                  <input
                    type="radio"
                    name="movement-type"
                    checked={filterType === value}
                    onChange={() => setFilterType(value)}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
          )}
          <div className="filters">
            <label>
              <span className="sr-only">Buscar</span>
              <input
                placeholder="Buscar por nombre o lugar"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            <label>
              Quién pagó
              <select
                aria-label="Quién pagó"
                value={filterPayer}
                onChange={(e) => setFilterPayer(e.target.value)}
              >
                <option value="">Todos</option>
                {everyPayer.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Moneda
              <select
                aria-label="Moneda"
                value={filterMoney}
                onChange={(event) => setFilterMoney(event.target.value)}
              >
                <option value="">Todas</option>
                <option value="PEN">Soles (S/)</option>
                <option value="USD">Dólares (US$)</option>
              </select>
            </label>
            <DateRangeFields value={filterDates} onChange={setFilterDates} />
          </div>
        </details>
        {payments ? null : (
          <p>No se pudieron cargar los pagos. Recarga la página para verlos.</p>
        )}
        {!everything ? (
          <p>Todavía no hay gastos. Registra el primero.</p>
        ) : !movements.length ? (
          <p>
            {loose || marked
              ? "No hay gastos con estos filtros."
              : "No hay movimientos con estos filtros."}
          </p>
        ) : (
          <>
            <div
              className="expense-table-wrap"
              role="region"
              aria-label={loose ? "Tabla de gastos" : "Tabla de movimientos"}
              tabIndex={0}
            >
              <table className="expense-table">
                <thead>
                  <tr>
                    {marked || divided.length ? (
                      <th scope="col" className="expense-reparto-column">
                        {marked ? "Elegir" : "Reparto"}
                      </th>
                    ) : null}
                    <th scope="col">{loose ? "Nombre" : "Movimiento"}</th>
                    <th scope="col">Fecha</th>
                    <th scope="col">{loose ? "Pagado por" : "Pagó"}</th>
                    {loose ? null : (
                      <th scope="col" className="expense-money">
                        Tu parte
                      </th>
                    )}
                    <th scope="col" className="expense-money">
                      Importe
                    </th>
                    <th scope="col">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.map((one) => {
                    if (one.kind === "payment")
                      return (
                        <tr key={one.key} data-movement="payment">
                          {marked || divided.length ? (
                            <td className="expense-reparto-column" />
                          ) : null}
                          <th scope="row">
                            <span className={paymentName}>
                              <PaymentIcon />
                              <span>
                                <h3>{paymentTitle(one, readers, name)}</h3>
                                {paymentNotes(one).length ? (
                                  <small>{paymentNotes(one).join(" · ")}</small>
                                ) : null}
                              </span>
                            </span>
                          </th>
                          <td className="expense-date">
                            {movementDate(one.date)}
                          </td>
                          <td>{one.senderId ? payerName(one.senderId) : ""}</td>
                          <td />
                          <td className="expense-money">
                            <PaymentValue payment={one} />
                          </td>
                          <td>
                            <div className="actions">
                              <button
                                type="button"
                                aria-label={`Ver detalle: ${paymentTitle(one, readers, name)}, ${movementDate(one.date)}`}
                                onClick={() => openPayment(one)}
                              >
                                Ver detalle
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    const e = one.expense;
                    return (
                      <Fragment key={e.id}>
                        <tr>
                          {marked || divided.length ? (
                            <td className="expense-reparto-column">
                              {marked
                                ? marker(e)
                                : isIndividual(e)
                                  ? null
                                  : repartoToggle(e)}
                            </td>
                          ) : null}
                          <th scope="row">
                            <h3>{e.description}</h3>
                            <PlaceNote expense={e} />
                            <MovedNote expense={e} />
                            {marked ? null : payingNote(e)}
                            {ownItems(e)}
                          </th>
                          <td className="expense-date">
                            <time dateTime={e.spentOn}>
                              {e.spentOn.split("-").reverse().join("/")}
                            </time>
                          </td>
                          <td>{payerNames(e, loose ? name : payerName)}</td>
                          {loose ? null : (
                            <td className="expense-money">{ownPart(e)}</td>
                          )}
                          <td className="expense-money">
                            <strong>
                              {formatMoney(BigInt(e.amountMinor), e.currency)}
                            </strong>
                          </td>
                          <td>
                            {marked ? (
                              <span className="expense-moved">
                                {unmovable(e)}
                              </span>
                            ) : null}
                            {marked
                              ? null
                              : (expenseActions(e) ?? (
                                  <span className="sr-only">
                                    Sin acciones disponibles
                                  </span>
                                ))}
                          </td>
                        </tr>
                        {isIndividual(e) ? null : (
                          <tr
                            id={`expense-reparto-desktop-${e.id}`}
                            className="expense-reparto-row"
                            hidden={!!marked || !expandedExpenses.has(e.id)}
                          >
                            <td colSpan={loose ? 6 : 7}>
                              <table
                                className="expense-reparto-table"
                                aria-label={`Reparto de ${e.description}`}
                              >
                                <caption>Reparto · {e.currency}</caption>
                                <thead>
                                  <tr>
                                    {taking(e).map((p) => (
                                      <th
                                        key={p.id}
                                        scope="col"
                                        data-self={
                                          p.id === context.participantId
                                        }
                                      >
                                        {p.displayName}
                                        {p.id === context.participantId ? (
                                          <span className="sr-only"> (tú)</span>
                                        ) : null}
                                      </th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody>
                                  <tr>
                                    {taking(e).map((p) => (
                                      <td
                                        key={p.id}
                                        data-self={
                                          p.id === context.participantId
                                        }
                                      >
                                        {shareAmount(e, p.id)}
                                        {partNote(e, p.id)}
                                      </td>
                                    ))}
                                  </tr>
                                </tbody>
                              </table>
                              {itemLines(e)}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="expense-mobile">
              {movements.map((one) => {
                if (one.kind === "payment")
                  return (
                    <article
                      className="expense-card expense-payment"
                      key={one.key}
                      data-movement="payment"
                    >
                      <PaymentCard
                        payment={one}
                        me={readers}
                        name={name}
                        onOpen={openPayment}
                      />
                    </article>
                  );
                const e = one.expense;
                return (
                  <article
                    className={`expense-card${marked ? " expense-choice" : ""}`}
                    data-chosen={!!marked?.includes(e.id)}
                    key={e.id}
                  >
                    {marked ? marker(e) : null}
                    <div>
                      <h3>{e.description}</h3>
                      <PlaceNote expense={e} />
                      <p className="expense-when">
                        <time dateTime={e.spentOn}>
                          {e.spentOn.split("-").reverse().join("/")}
                        </time>{" "}
                        ·{" "}
                        {whoPaid(e, name, loose ? undefined : me).replace(
                          /^p/,
                          "P",
                        )}
                      </p>
                      <strong>
                        {formatMoney(BigInt(e.amountMinor), e.currency)}
                      </strong>
                      {loose || marked ? null : (
                        <p className="expense-own-part">
                          {ownPart(e)
                            ? `Tu parte ${ownPart(e)}`
                            : "No participas"}
                        </p>
                      )}
                      <MovedNote expense={e} />
                      {marked ? null : payingNote(e)}
                      {ownItems(e)}
                      {marked && unmovable(e) ? (
                        <span className="expense-moved">{unmovable(e)}</span>
                      ) : null}
                    </div>
                    {isIndividual(e) ? null : (
                      <>
                        {marked ? null : repartoToggle(e, true)}
                        <div
                          id={`expense-reparto-mobile-${e.id}`}
                          className="expense-reparto-mobile"
                          hidden={!!marked || !expandedExpenses.has(e.id)}
                        >
                          <h4>Reparto · {e.currency}</h4>
                          <dl aria-label={`Reparto de ${e.description}`}>
                            {taking(e).map((p) => (
                              <div
                                key={p.id}
                                data-self={p.id === context.participantId}
                              >
                                <dt>
                                  {p.displayName}
                                  {p.id === context.participantId ? (
                                    <span className="sr-only"> (tú)</span>
                                  ) : null}
                                  {partNote(e, p.id)}
                                </dt>
                                <dd>{shareAmount(e, p.id)}</dd>
                              </div>
                            ))}
                          </dl>
                          {itemLines(e)}
                        </div>
                      </>
                    )}
                    {marked ? null : expenseActions(e)}
                  </article>
                );
              })}
            </div>
          </>
        )}
      </section>
      {summary ? (
        <section className="home-trip-totals" aria-label="Totales del espacio">
          <h2>{loose ? "Tu gasto total" : "Total de gastos del espacio"}</h2>
          <div>
            {(["PEN", "USD"] as const).map((currency) => (
              <p key={currency}>
                <span>{currency}</span>
                <strong>
                  {formatMoney(
                    loose
                      ? ownTotal(currency)
                      : BigInt(
                          originalTotals?.[currency] ??
                            summary[currency].totalMinor,
                        ),
                    currency,
                  )}
                </strong>
              </p>
            ))}
          </div>
          {loose ? null : (
            <p className="home-trip-note">
              {me
                ? `Tu parte: ${(["PEN", "USD"] as const)
                    .filter(
                      (currency) =>
                        currency === "PEN" ||
                        expenses.some((e) => e.currency === currency),
                    )
                    .map((currency) =>
                      formatMoney(ownTotal(currency), currency),
                    )
                    .join(" y ")}. `
                : ""}
              Los pagos no se suman aquí.
            </p>
          )}
        </section>
      ) : null}
      <PaymentModal
        open={!!openedPayment}
        locked={false}
        step="detail"
        returnFocusRef={opener}
        onCancel={() => setOpened(null)}
      >
        {openedPayment ? (
          <section className="settlement-payment-detail">
            <h2 id="payment-modal-title" tabIndex={-1}>
              {paymentTitle(openedPayment, readers, name)}
            </h2>
            <PaymentDetail
              key={openedPayment.key}
              payment={openedPayment}
              me={readers}
              name={name}
              place={openedPayment.source === "home" ? undefined : spaceName}
            >
              {openedPayment.state === "pending" ||
              deniable(openedPayment, (id) => canActFor(context, id)) ? (
                <Link
                  className="payment-detail-link"
                  href={`${spaceId ? `/espacios/${spaceId}/pagos` : "/pagos"}${
                    openedPayment.state === "pending"
                      ? ""
                      : `?negar=${encodeURIComponent(openedPayment.key)}`
                  }`}
                >
                  {openedPayment.state === "pending"
                    ? "Revisar en Saldos"
                    : openedPayment.receiverId
                      ? "Marcar como no recibido"
                      : "Revertir consolidación"}
                </Link>
              ) : null}
            </PaymentDetail>
          </section>
        ) : null}
      </PaymentModal>
    </main>
  );
}
