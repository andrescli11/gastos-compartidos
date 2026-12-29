"use client";
import { canActFor, useSpaceApi } from "./space-client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CaretDownIcon,
  ChatTextIcon,
  NoteIcon,
  PlusIcon,
  XIcon,
} from "@phosphor-icons/react";
import ExpenseChat, { type ChatHandle, type ChatStage } from "./expense-chat";
import ExpenseConfirmationModal from "./expense-confirmation-modal";
import ExpenseRow, {
  chatDraft,
  chatExpense,
  decimal,
  editable,
  equalParts,
  guided,
  itemsGap,
  kept,
  manualExpense,
  needsAcknowledgement,
  saidApart,
  partMoney,
  payload,
  recalculate,
  rowErrors,
  savedItems,
  splitText,
  started,
  type EditableRow,
  type Session,
} from "./expense-row";
import { nameOf, useHints } from "./expense-details";
import ExpenseGuide from "./expense-guide";
import LoosePeople, { unnamed } from "./loose-people";
import { useTripNavigation, useTripNavigationGuard } from "./trip-navigation";
import { parseCsv, CSV_LIMITS, CsvError, type CsvTable } from "@/domain/csv";
import { mainPayer, payerNames, payersProblem, whoPaid } from "@/domain/payers";
import {
  CHAT_LIMITS,
  placePeople,
  planGroup,
  type ChatExpense,
  type ChatReply,
  type ChatRequest,
} from "@/domain/expense-chat";
import { isTemplate, templateRows } from "@/domain/expense-template";
import { formatMoney } from "@/domain/money";
import {
  forgetPending,
  recoverPending,
  rememberPending,
  type PendingOperation,
} from "@/domain/pending-operation";
import type { InviteMode } from "@/domain/invite";
import type { ImportJob } from "@/server/import-contract";
import InviteOptions, { InviteOffer } from "./invite-options";
import { usersApi } from "./users-client";
import split from "./reparto.module.css";
import styles from "./expense-entry.module.css";

type Method = "manual" | "ai";
/** What survives when the space changes: people and splits belong to each space. */
export type EntryCarry = {
  method: Method | null;
  rows: Pick<
    EditableRow,
    | "description"
    | "what"
    | "place"
    | "placeFound"
    | "noPlace"
    | "bank"
    | "spentOn"
    | "amountText"
    | "amountMinor"
    | "currency"
    | "draftItems"
  >[];
};
/** Place and bank data after another message about the same expense. */
function keepSource(row: EditableRow, old: EditableRow, item: ChatExpense) {
  const bank = row.bank ?? old.bank;
  return item.place
    ? { bank, placeFound: !!old.placeFound && item.place === old.place }
    : old.place || old.noPlace
      ? // It was removed: it is not suggested again.
        { bank, place: undefined, placeFound: false, noPlace: true }
      : { bank };
}
type ConfirmCommand = {
  operation: "confirm";
  id: string;
  expectedVersion: number;
};
class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    signal: init?.signal ?? AbortSignal.timeout(30000),
  });
  const data = await response.json();
  if (!response.ok)
    throw new ApiError(
      response.status,
      typeof data.error === "string"
        ? data.error
        : "No se pudo completar la operación.",
      typeof data.code === "string" ? data.code : undefined,
    );
  return data as T;
}
/** Only the chosen people take part in an expense of Personal. */
const taking = (account: Session, chosen: string[]): Session => ({
  ...account,
  participants: [...new Set([account.participantId, ...chosen])].flatMap(
    (id) => account.participants.find((person) => person.id === id) ?? [],
  ),
});
/** Ids of the people asked for; PostgreSQL creates the ones it lacks. */
async function loosePeople(
  api: <T>(url: string, init?: RequestInit) => Promise<T>,
  csrfToken: string,
  command: { names: string[]; unnamed?: number },
) {
  return (
    await api<{ people: string[] }>("/api/spaces", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify({ operation: "people", ...command }),
    })
  ).people;
}
export default function ImportWorkspace({
  spaceId,
  spaceName,
  personal: home = false,
  spaces,
  carry,
  onSpaceChange,
  onClose,
  onSaved,
}: {
  spaceId?: string;
  spaceName: string;
  /** Each expense is only mine, or shared with the people chosen for it. */
  personal?: boolean;
  /** On the home page the space is chosen here. */
  spaces?: { id: string; name: string }[];
  carry?: EntryCarry;
  onSpaceChange?: (id: string, carry: EntryCarry) => void;
  /** Without it this is a page of its own. */
  onClose?: () => void;
  onSaved?: () => void;
}) {
  const scopedRequest = useSpaceApi(spaceId);
  const api = useCallback(
    <T,>(url: string, init?: RequestInit) =>
      scopedRequest(request<T>, url, init),
    [scopedRequest],
  );
  const pendingScope = spaceId ? (`imports:${spaceId}` as const) : "imports";

  const expireSession = useTripNavigation()?.expire;
  const router = useRouter();
  const [account, setAccount] = useState<Session | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [shared, setShared] = useState(false);
  const personal = home && !shared;
  const loose = home && shared;
  const chosenPeople = picked.filter((id) => id !== account?.participantId);
  const hints = useHints();
  const session = useMemo(() => {
    const people =
      account && home ? taking(account, shared ? picked : []) : account;
    return people && { ...people, hints };
  }, [account, home, shared, picked, hints]);
  /** The latest group, for changes that wait for the previous one. */
  const group = useRef<string[]>([]);
  const ledger = useRef<Session | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const waiting = useRef<number | undefined>(undefined);
  const [count, setCount] = useState(2);
  const [settling, setSettling] = useState(0);
  const [wanted, setWanted] = useState(false);
  /** Files being chosen or read: what was chosen before moves aside. */
  const [stage, setStage] = useState<ChatStage>("");
  const reading = stage === "reading";
  const adjusting =
    settling > 0 || (loose && count !== chosenPeople.length + 1);
  const [job, setJob] = useState<ImportJob | null>(null);
  const [rows, setRows] = useState<EditableRow[]>([]);
  const [sourceType, setSourceType] =
    useState<ImportJob["sourceType"]>("manual");
  const [dirty, setDirty] = useState(!!carry?.rows.length),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true);
  const [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const [review, setReview] = useState(false);
  /** Choosing how the others will say their share. */
  const [inviting, setInviting] = useState(false);
  /** Saved, but the invitation was not created yet. */
  const [keptAsMine, setKeptAsMine] = useState(false);
  const created = useRef<{ body: string; key: string } | null>(null);
  /** Null until known. */
  const [chat, setChat] = useState<boolean | null>(null);
  const [chosen, setChosen] = useState<Method | null>(carry?.method ?? null);
  /** A file that is not the template, offered to the assistant. */
  const [other, setOther] = useState<File | null>(null);
  /** What the guided steps suggest to write, and the assistant's last words. */
  const [hint, setHint] = useState("");
  const [note, setNote] = useState<{ text: string } | null>(null);
  /** The space and the method, brought back in the middle of the steps. */
  const [choosing, setChoosing] = useState(false);
  const chatHandle = useRef<ChatHandle>(null);
  const upload = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const picker = useRef<HTMLSelectElement>(null);
  const initial = useRef(carry);
  const modalReturnFocus = useRef<HTMLElement | null>(null);
  const leaving = useRef(false);
  const [pending, setPending] =
    useState<PendingOperation<ConfirmCommand> | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const fail = useCallback(
    (cause: unknown) => {
      if (cause instanceof ApiError && cause.status === 401) {
        expireSession?.();
        setAccount(null);
        setRows([]);
        setJob(null);
        setPending(null);
        setUncertain(false);
        try {
          forgetPending(sessionStorage, pendingScope);
        } catch {}
        setError("La sesión terminó. Vuelve a ingresar con tu PIN.");
      } else
        setError(
          cause instanceof ApiError
            ? cause.message
            : "No se pudo conectar. Inténtalo de nuevo.",
        );
    },
    [expireSession, pendingScope],
  );
  const acceptJob = useCallback((value: ImportJob) => {
    setJob(value);
    setRows((current) =>
      value.rows.map((row) => ({
        ...editable(row),
        ...kept(current.find((old) => old.id === row.id)),
      })),
    );
    if (ledger.current) {
      // A recovered draft brings back the people it was shared with.
      const all = new Set([
        ...group.current,
        ...value.rows.flatMap((row) => [
          row.payerId,
          ...(row.payers ?? []).map((one) => one.participantId),
          ...row.splits.map((part) => part.participantId),
        ]),
      ]);
      all.delete(ledger.current.participantId ?? "");
      if (
        value.rows.some((row) =>
          row.splits.some(
            (part) => part.participantId !== ledger.current?.participantId,
          ),
        )
      )
        setShared(true);
      group.current = [...all];
      setPicked(group.current);
      setCount(Math.max(2, group.current.length + 1));
    }
    setSourceType(value.sourceType);
    setDirty(false);
  }, []);
  useEffect(() => {
    let active = true;
    void api<Session>("/api/session")
      .then(async (s) => {
        const saved = await recoverPending<ConfirmCommand>(
          s.csrfToken,
          sessionStorage,
          pendingScope,
        );
        if (!active) return;
        if (home) ledger.current = s;
        setAccount(s);
        if (saved) {
          setPending(saved);
          setUncertain(true);
          const response = await api<{ job: ImportJob }>(
            "/api/imports?id=" + encodeURIComponent(saved.command.id),
          );
          if (active) acceptJob(response.job);
        } else {
          const start = home ? taking(s, []) : s;
          setRows(
            initial.current?.rows.length
              ? initial.current.rows.map((values, index) => {
                  const row = manualExpense(start, index + 1);
                  return {
                    ...row,
                    ...values,
                    splits: equalParts(
                      row.beneficiaries,
                      values.amountText,
                      row.payerId,
                    ),
                  };
                })
              : [manualExpense(start)],
          );
        }
      })
      .catch(fail)
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [acceptJob, api, fail, home, pendingScope]);
  useEffect(() => {
    let active = true;
    // The form works the same when the assistant is off or cannot be reached.
    void api<{ enabled: boolean }>("/api/chat")
      .then((value) => {
        if (active) setChat(value.enabled === true);
      })
      .catch(() => {
        if (active) setChat(false);
      });
    return () => {
      active = false;
    };
  }, [api]);
  useEffect(() => {
    if (initial.current) picker.current?.focus();
    else {
      title.current?.focus({ preventScroll: true });
    }
  }, []);
  const hasUnsaved = dirty || job?.state === "preview";
  useEffect(() => {
    if (!hasUnsaved && !busy && !uncertain && !review && !reading) return;
    const handler = (event: BeforeUnloadEvent) => {
      if (leaving.current || keptAsMine) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [hasUnsaved, busy, uncertain, review, reading, keptAsMine]);
  useTripNavigationGuard(() => {
    if (reading) {
      chatHandle.current?.stop();
      return false;
    }
    if (busy || uncertain || review) {
      setError(
        "Termina la revisión o comprueba la operación pendiente antes de salir.",
      );
      return false;
    }
    return (
      !hasUnsaved ||
      window.confirm("Hay gastos sin guardar. ¿Quieres descartarlos y salir?")
    );
  });
  async function requestClose(discarded = false) {
    if (busy || uncertain) return;
    // It says what was read so far and what can be done with it.
    if (reading && !discarded) {
      chatHandle.current?.stop();
      return;
    }
    if (review) {
      setReview(false);
      return;
    }
    if (
      hasUnsaved &&
      !window.confirm("Hay gastos sin guardar. ¿Quieres descartarlos y salir?")
    )
      return;
    await cancel();
  }
  const locked =
    busy ||
    reading ||
    uncertain ||
    review ||
    (!!job && job.state !== "preview");
  const completed = new Set(
    job?.results.filter((r) => r.status === "persisted").map((r) => r.rowId) ??
      [],
  );
  const selected = rows.filter((r) => r.selected && !completed.has(r.id));
  const invalid = session
    ? selected.some(
        (r) =>
          rowErrors(r, session).length ||
          (needsAcknowledgement(r) && !r.reviewed) ||
          ((r.duplicateExpenseIds.length > 0 ||
            r.warnings.includes("DUPLICATE_IN_BATCH")) &&
            !r.keepBoth),
      )
    : true;
  const drafts = selected.filter(started);
  const totals = { PEN: 0n, USD: 0n };
  for (const row of selected)
    if (
      (row.currency === "PEN" || row.currency === "USD") &&
      /^\d+$/.test(row.amountMinor)
    )
      totals[row.currency] += BigInt(row.amountMinor);
  function reset() {
    setJob(null);
    setRows(session ? [manualExpense(session)] : []);
    setDirty(false);
    setReview(false);
    setSourceType("manual");
    setOther(null);
    setError("");
    setMessage("");
  }
  function change(id: string, values: Partial<EditableRow>, financial = true) {
    setRows((current) =>
      current.map((row) => {
        if (row.id !== id) return row;
        const next = {
          ...row,
          ...values,
          ...(financial ? { reviewed: false, keepBoth: false } : {}),
          // Written by hand: what the assistant worked out no longer applies.
          ...("amountText" in values
            ? { draftItems: [], byItem: false, parts: undefined }
            : "splits" in values
              ? { byItem: false, parts: undefined, among: undefined }
              : {}),
        };
        // The cents left over follow whoever paid.
        const settled =
          session && "payerId" in values ? recalculate(next, session) : next;
        return settled.payerId && settled.beneficiaries.length
          ? { ...settled, notes: [] }
          : settled;
      }),
    );
    setDirty(true);
    setReview(false);
    setError("");
    setMessage("");
  }
  /** `swap` gives somebody's part to another person: it only changes who it is. */
  function regroup(ids: string[], known: Session, swap?: [string, string]) {
    const before = group.current.length + 1;
    const next = taking(known, ids).participants.map((person) => person.id);
    const now = (id: string) => (swap?.[0] === id ? swap[1] : id);
    group.current = ids;
    ledger.current = known;
    setAccount(known);
    setPicked(ids);
    setRows((current) =>
      current.map((row) => {
        if (completed.has(row.id)) return row;
        // An expense shared by everyone stays shared by everyone.
        const beneficiaries =
          !row.custom && row.beneficiaries.length === before
            ? next
            : row.beneficiaries.map(now).filter((id) => next.includes(id));
        const moved = <T extends { people: string[] }>(part: T): T => ({
          ...part,
          people: part.people.map(now).filter((id) => next.includes(id)),
        });
        const payerId = now(row.payerId);
        // Without one of them, who paid is asked again.
        const payers = row.payers?.map((one) => ({
          ...one,
          participantId: now(one.participantId),
        }));
        const paid = payers?.every((one) => next.includes(one.participantId))
          ? payers
          : undefined;
        const changed = {
          ...row,
          draftItems: row.draftItems.map(moved),
          parts: row.parts?.map(moved),
          beneficiaries,
          payers: paid,
          told: { ...row.told, payer: row.told.payer && !!paid === !!payers },
          payerId:
            !payerId || next.includes(payerId)
              ? payerId
              : (known.participantId ?? ""),
          customAmounts: Object.fromEntries(
            Object.entries(row.customAmounts).map(([id, text]) => [
              now(id),
              text,
            ]),
          ),
          splits: row.custom
            ? row.splits
                .map((part) => ({
                  ...part,
                  participantId: now(part.participantId),
                }))
                .filter((part) => next.includes(part.participantId))
            : equalParts(
                beneficiaries,
                row.amountText,
                !payerId || next.includes(payerId)
                  ? mainPayer({ payerId, payers: paid })
                  : (known.participantId ?? ""),
              ),
          reviewed: false,
          keepBoth: false,
        };
        // The assistant's split is worked out again for whoever is left.
        return changed.byItem || changed.parts
          ? recalculate(changed, taking(known, ids))
          : changed;
      }),
    );
    setReview(false);
    setError("");
    setMessage("");
  }
  /** Only mine, or shared: two people until told otherwise. */
  function share(next: boolean) {
    if (next === shared || locked || !ledger.current) return;
    setShared(next);
    const known = ledger.current;
    if (next && group.current.length) {
      const ids = group.current;
      // Until now it was only shared with oneself.
      group.current = [];
      return regroup(ids, known);
    }
    if (!next) {
      const me = known.participantId ?? "";
      setRows((current) =>
        current.map((row) =>
          completed.has(row.id)
            ? row
            : {
                ...row,
                payerId: me,
                payers: undefined,
                beneficiaries: [me],
                custom: false,
                customAmounts: {},
                byItem: false,
                parts: undefined,
                among: undefined,
                draftItems: row.draftItems.map((item) => ({
                  ...item,
                  who: "EVERYONE" as const,
                  people: [],
                })),
                splits: equalParts([me], row.amountText),
                reviewed: false,
                keepBoth: false,
              },
        ),
      );
      setReview(false);
      setError("");
      setMessage("");
      return;
    }
    void settle(async () => {
      const { ids, known: fresh } = await spare(1, known);
      regroup(ids, fresh);
      return true;
    }).then((done) => {
      if (!done) setShared(false);
    });
  }
  /** One change at a time, without blocking the form while it is saved. */
  function settle(work: () => Promise<boolean>) {
    setSettling((value) => value + 1);
    const result = queue.current.then(work).catch((cause) => {
      fail(cause);
      return false;
    });
    queue.current = result.then(() => setSettling((value) => value - 1));
    return result;
  }
  async function people(command: { names: string[]; unnamed?: number }) {
    const found = await loosePeople(api, session?.csrfToken ?? "", command);
    return { found, known: await api<Session>("/api/session") };
  }
  /** Unnamed people that this expense is not using yet. */
  async function spare(extra: number, known: Session) {
    const using = group.current.filter((id) =>
      unnamed(
        known.participants.find((person) => person.id === id)?.displayName ??
          "",
      ),
    );
    const answer = await people({ names: [], unnamed: using.length + extra });
    return {
      known: answer.known,
      ids: answer.found
        .filter((id) => !group.current.includes(id))
        .slice(0, extra),
    };
  }
  function changeCount(total: number) {
    setCount(total);
    clearTimeout(waiting.current);
    waiting.current = window.setTimeout(() => {
      waiting.current = undefined;
      void settle(async () => {
        const known = ledger.current;
        if (!known) return false;
        const missing = total - 1 - group.current.length;
        if (missing > 0) {
          const { ids, known: fresh } = await spare(missing, known);
          regroup([...group.current, ...ids], fresh);
        } else if (missing < 0) {
          // People with a name leave last.
          const ids = [...group.current];
          for (let left = -missing; left > 0; left--) {
            const at = ids
              .map((id) =>
                unnamed(
                  known.participants.find((person) => person.id === id)
                    ?.displayName ?? "",
                ),
              )
              .lastIndexOf(true);
            ids.splice(at < 0 ? ids.length - 1 : at, 1);
          }
          regroup(ids, known);
        }
        return true;
      }).then((done) => {
        if (!done && !waiting.current) setCount(group.current.length + 1);
      });
    }, 400);
  }
  function namePerson(id: string, name: string) {
    return settle(async () => {
      if (!ledger.current || !group.current.includes(id)) return false;
      const { ids, known } = name
        ? await people({ names: [name] }).then(({ found, known }) => ({
            ids: found,
            known,
          }))
        : await spare(1, ledger.current);
      if (ids[0] === id) return true;
      if (ids[0] === known.participantId || group.current.includes(ids[0])) {
        setError(`${name} ya está en este gasto. Escribe otro nombre.`);
        return false;
      }
      regroup(
        group.current.map((item) => (item === id ? ids[0] : item)),
        known,
        [id, ids[0]],
      );
      return true;
    });
  }
  function addRow() {
    if (!session || rows.length >= 200) return;
    const value = manualExpense(
      session,
      Math.max(0, ...rows.map((r) => r.sourceRow)) + 1,
    );
    setRows((current) => [...current, value]);
    requestAnimationFrame(() =>
      document.getElementById(`description-${value.id}`)?.focus(),
    );
    setDirty(true);
    setReview(false);
  }
  /** How many they were and their names, as the person told the assistant. */
  async function applyGroup(
    told: NonNullable<ChatReply["group"]>,
    expenses: ChatExpense[],
  ) {
    let known = ledger.current!;
    const plan = planGroup(
      group.current.map((id) => ({
        id,
        unnamed: unnamed(
          known.participants.find((person) => person.id === id)?.displayName ??
            "",
        ),
      })),
      told,
      expenses,
    );
    let created: string[] = [];
    let extra: string[] = [];
    if (told.names.length)
      ({ found: created, known } = await people({ names: told.names }));
    if (plan.missing)
      ({ ids: extra, known } = await spare(plan.missing, known));
    const free = [...plan.unnamed, ...extra];
    const ids = [...new Set([...plan.named, ...created, ...free])].filter(
      (id) => id !== known.participantId,
    );
    group.current = ids;
    ledger.current = known;
    setAccount(known);
    setPicked(ids);
    setCount(ids.length + 1);
    return {
      known: taking(known, ids),
      expenses: expenses.map((expense) => placePeople(expense, created, free)),
    };
  }
  /** One request to the assistant, without touching the form. */
  async function askChat(turn: ChatRequest, signal?: AbortSignal) {
    const limit = AbortSignal.timeout(62000);
    try {
      return await api<ChatReply>("/api/chat", {
        method: "POST",
        headers: requestHeaders(crypto.randomUUID()),
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
        body: JSON.stringify({
          ...turn,
          ...(loose ? { people: chosenPeople } : {}),
        } satisfies ChatRequest),
      });
    } catch (cause) {
      if (cause instanceof ApiError) {
        if (cause.status === 401) fail(cause);
        throw cause;
      }
      throw new Error("No se pudo conectar. Inténtalo de nuevo.");
    }
  }
  /** What was read from many files goes after what was already there. */
  async function addFound(
    found: ChatExpense[],
    told: ChatReply["group"],
    text: string,
  ) {
    if (!session) return;
    let known: Session = session;
    let expenses = found;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (told && expenses.length)
        ({ known, expenses } = await applyGroup(told, expenses));
      known = { ...known, hints };
      setNote({ text });
      if (!expenses.length) return;
      const counted = !!told && (told.total !== null || told.names.length > 0);
      setRows((current) => {
        const before = current.filter(
          (row) => completed.has(row.id) || started(row),
        );
        const start = Math.max(0, ...before.map((row) => row.sourceRow)) + 1;
        return [
          ...before,
          ...expenses.map((item, index) =>
            chatExpense(
              known,
              item,
              start + index,
              loose,
              counted || before.some((row) => row.told.people),
            ),
          ),
        ];
      });
      setSourceType(job?.sourceType ?? "manual");
      setDirty(true);
    } catch (cause) {
      fail(cause);
      throw cause instanceof ApiError
        ? cause
        : new Error("No se pudo conectar. Inténtalo de nuevo.");
    } finally {
      setBusy(false);
    }
  }
  /** The model only fills this form: saving still needs Agregar and Confirmar. */
  async function sendChat(turn: Omit<ChatRequest, "drafts">) {
    if (!session || locked || adjusting) throw new Error("Espera un momento.");
    const saved = rows.filter((row) => completed.has(row.id));
    const drafts = rows.filter((row) => !completed.has(row.id) && started(row));
    if (drafts.length > CHAT_LIMITS.expenses)
      throw new Error(
        `El asistente trabaja con hasta ${CHAT_LIMITS.expenses} gastos a la vez. Corrige estos con «Manual».`,
      );
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const reply = await askChat({
        ...turn,
        drafts: drafts.map((row) => chatDraft(row, session)),
      });
      if (reply.readAgain?.length) return reply;
      let known: Session = session;
      let expenses = reply.expenses;
      if (reply.group && expenses.length)
        ({ known, expenses } = await applyGroup(reply.group, expenses));
      known = { ...known, hints };
      setNote({ text: reply.reply });
      if (drafts.length || expenses.length) {
        const start = Math.max(0, ...saved.map((row) => row.sourceRow)) + 1;
        const counted =
          !!reply.group &&
          (reply.group.total !== null || reply.group.names.length > 0);
        const taken = new Set<string>();
        const next = expenses.map((item, index) => {
          const row = chatExpense(
            known,
            item,
            start + index,
            loose,
            counted || drafts.some((draft) => draft.told.people),
          );
          // The same expenses in the same order keep what was confirmed. If one
          // was added or removed, the others are told by what they say.
          const old =
            expenses.length === drafts.length
              ? drafts[index]
              : drafts.find(
                  (draft) =>
                    !taken.has(draft.id) &&
                    draft.description === row.description &&
                    draft.what === row.what &&
                    draft.spentOn === row.spentOn &&
                    draft.amountMinor === row.amountMinor,
                );
          if (old) taken.add(old.id);
          return old
            ? {
                ...row,
                id: old.id,
                ...keepSource(row, old, item),
                apart: old.apart,
                told: {
                  ...row.told,
                  payer:
                    row.told.payer ||
                    (old.told.payer &&
                      old.payerId === row.payerId &&
                      JSON.stringify(old.payers) ===
                        JSON.stringify(row.payers)),
                  split:
                    row.told.split ||
                    (old.told.split &&
                      JSON.stringify(old.splits) ===
                        JSON.stringify(row.splits)),
                },
              }
            : row;
        });
        setRows([
          ...saved,
          ...(next.length || saved.length
            ? next
            : [manualExpense(known, start)]),
        ]);
        setSourceType(job?.sourceType ?? "manual");
        setDirty(true);
      }
      return reply;
    } catch (cause) {
      throw cause instanceof Error && !(cause instanceof TypeError)
        ? cause
        : new Error("No se pudo conectar. Inténtalo de nuevo.");
    } finally {
      setBusy(false);
    }
  }
  /** Reads the template exactly and without AI. Null when the file is something else. */
  async function readTemplate(file: File): Promise<string | null> {
    if (!session || locked) throw new Error("Espera un momento.");
    let sheets: { name: string; table: CsvTable }[];
    const type = /\.csv$/i.test(file.name) ? "csv" : "excel";
    if (type === "csv") {
      if (file.size > CSV_LIMITS.bytes)
        throw new Error("El archivo supera el límite de 15 MB.");
      const bytes = await file.arrayBuffer();
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        // Excel on Windows still saves CSV with the older encoding.
        text = new TextDecoder("windows-1252").decode(bytes);
      }
      sheets = ([";", ",", "\t"] as const).flatMap((separator) => {
        try {
          return [{ name: "", table: parseCsv(text, separator) }];
        } catch {
          return [];
        }
      });
    } else {
      if (file.size > 4 * 1024 * 1024)
        throw new Error("El archivo de Excel supera el límite de 4 MB.");
      sheets = (
        await api<{ sheets: { name: string; table: CsvTable }[] }>(
          "/api/imports/source",
          {
            method: "POST",
            headers: {
              "Content-Type":
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              "X-CSRF-Token": session.csrfToken,
            },
            body: file,
          },
        )
      ).sheets;
    }
    const sheet = sheets.find(({ table }) => isTemplate(table));
    if (!sheet) return null;
    const source = [file.name, sheet.name]
      .filter(Boolean)
      .join(" · ")
      .slice(-120);
    let found;
    try {
      found = templateRows(sheet.table, {
        participants: session.participants,
        participantId: session.participantId,
        canPay: (id) => canActFor(session, id),
      });
    } catch (cause) {
      throw new Error(
        cause instanceof CsvError && cause.code === "TOO_MANY_CANDIDATES"
          ? "La plantilla admite hasta 200 gastos por archivo."
          : `No se pudo leer la fila ${cause instanceof CsvError ? (cause.row ?? 1) : 1} de la plantilla.`,
      );
    }
    if (!found.length)
      throw new Error("La plantilla está vacía. Escribe un gasto por fila.");
    // Uploading the corrected file again replaces what it had brought.
    const keep = (list: EditableRow[]) =>
      list.filter(
        (row) =>
          completed.has(row.id) || (started(row) && row.sourceSheet !== source),
      );
    if (keep(rows).length + found.length > 200)
      throw new Error("Puedes registrar hasta 200 gastos a la vez.");
    const next = found.map(
      ({ notes, amountText, beneficiaries, ...values }) => {
        const row: EditableRow = {
          ...editable({
            ...values,
            id: crypto.randomUUID(),
            splits: equalParts(beneficiaries, amountText, values.payerId),
            selected: true,
            reviewed: false,
            keepBoth: false,
            sourceSheet: source,
            duplicateExpenseIds: [],
          }),
          amountText,
          beneficiaries,
          custom: false,
          customAmounts: {},
          notes,
        };
        row.flagged =
          !!notes.length ||
          !!row.warnings.length ||
          !!rowErrors(row, session).length;
        return method === "ai" ? guided(row, session, loose) : row;
      },
    );
    setRows((current) => [...keep(current), ...next]);
    setSourceType(job?.sourceType ?? type);
    setDirty(true);
    setReview(false);
    setOther(null);
    const flagged = next.filter((row) => row.flagged).length;
    const text = `Leí la plantilla: ${next.length === 1 ? "1 gasto" : `${next.length} gastos`}. ${
      flagged
        ? `${flagged === 1 ? "Hay 1 que necesita" : `Hay ${flagged} que necesitan`} una corrección.`
        : "Revísalos y agrégalos."
    }`;
    setNote({ text });
    return text;
  }
  async function openFile(file: File) {
    setBusy(true);
    setError("");
    setMessage("");
    setOther(null);
    try {
      if (!/\.(xlsx|csv)$/i.test(file.name))
        throw new Error("Sube la plantilla en Excel (.xlsx) o CSV.");
      const text = await readTemplate(file);
      if (text) setMessage(text);
      else if (chat) setOther(file);
      else
        setError(
          "Este archivo no es la plantilla. Descárgala, copia tus gastos en ella y vuelve a subirla.",
        );
    } catch (cause) {
      if (cause instanceof ApiError) fail(cause);
      else setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function changeSpace(id: string) {
    if (locked || !onSpaceChange) return;
    if (job && !(await discardJob())) return;
    onSpaceChange(id, {
      method: chosen,
      rows: rows
        .filter(started)
        .map(
          ({
            description,
            what,
            place,
            placeFound,
            noPlace,
            bank,
            spentOn,
            amountText,
            amountMinor,
            currency,
            draftItems,
          }) => ({
            description,
            what,
            place,
            placeFound,
            noPlace,
            bank,
            spentOn,
            amountText,
            amountMinor,
            currency,
            // Who paid each one belongs to the previous space.
            draftItems: draftItems.map((item) => ({
              ...item,
              who: "EVERYONE" as const,
              people: [],
            })),
          }),
        ),
    });
  }
  /** Nobody owes anything: only my part is recorded. */
  async function keepOwnPart() {
    if (locked || invalid || !session) return;
    const mine = drafts.map((row) => ({
      row,
      part: row.splits.find(
        (part) => part.participantId === session?.participantId,
      )?.amountMinor,
    }));
    const without = mine.find(({ part }) => !part);
    if (without) {
      setError(
        `No tienes una parte en «${nameOf(without.row, hints)}». Quítalo o guárdalo completo.`,
      );
      return;
    }
    if (job && !(await discardJob())) return;
    const only = taking(session, []);
    setJob(null);
    setShared(false);
    setChosen("manual");
    setSourceType("manual");
    setRows(
      mine.map(({ row, part }, index) => {
        const next = manualExpense(only, index + 1);
        return {
          ...next,
          description: `${nameOf(row, hints).slice(0, 229)} (mi parte)`,
          place: row.place,
          bank: row.bank,
          spentOn: row.spentOn,
          amountText: decimal(part!),
          amountMinor: part!,
          currency: row.currency,
          splits: equalParts(next.beneficiaries, decimal(part!)),
        };
      }),
    );
    setDirty(true);
    setWanted(true);
  }
  async function copySummary() {
    if (!session) return;
    const name = (id: string) =>
      session.participants.find((person) => person.id === id)?.displayName;
    const text = drafts
      .map((row) =>
        [
          `${nameOf(row, hints)} (${row.spentOn}): ${partMoney(row.amountMinor, row.currency)}, ${whoPaid(row, (id) => name(id) ?? "")}`,
          ...row.splits.map(
            (part) =>
              `${name(part.participantId)}: ${partMoney(part.amountMinor, row.currency)}`,
          ),
        ].join("\n"),
      )
      .join("\n\n");
    setError("");
    try {
      await navigator.clipboard.writeText(text);
      setMessage("Resumen copiado. Pégalo en WhatsApp o donde quieras.");
    } catch {
      setError("No se pudo copiar el resumen en este dispositivo.");
    }
  }
  function requestHeaders(key: string) {
    return {
      "Content-Type": "application/json",
      "X-CSRF-Token": session?.csrfToken ?? "",
      "Idempotency-Key": key,
    };
  }
  /** `direct`: everything was already reviewed step by step. */
  async function prepare(direct = false) {
    if (adjusting) {
      setWanted(true);
      return;
    }
    if (!session || locked || !selected.length || invalid) return;
    modalReturnFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    // They were asked about already: only the answer is sent.
    const sendable = (row: EditableRow) => {
      const value = payload(row, session);
      return saidApart(row, rows) ? { ...value, keepBoth: true } : value;
    };
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const command = job
        ? {
            operation: "save",
            id: job.id,
            expectedVersion: job.version,
            rows: rows.map((row) => {
              const value = sendable(row);
              return !needsAcknowledgement(row) && row.selected
                ? { ...value, reviewed: true }
                : value;
            }),
          }
        : {
            operation: "create",
            sourceType,
            rows: rows.map((row) => {
              const value = sendable(row);
              return !needsAcknowledgement(row) && row.selected
                ? { ...value, reviewed: true }
                : value;
            }),
          };
      const send = (body: object) =>
        api<{ job: ImportJob }>("/api/imports", {
          method: "POST",
          headers: requestHeaders(crypto.randomUUID()),
          body: JSON.stringify(body),
        });
      let response = await send(command);
      // The draft notices the look-alikes that were already told apart.
      const answered = (row: ImportJob["rows"][number]) =>
        row.selected &&
        !row.reviewed &&
        row.keepBoth &&
        !row.duplicateExpenseIds.length &&
        row.warnings.includes("DUPLICATE_IN_BATCH") &&
        !needsAcknowledgement({
          ...row,
          warnings: row.warnings.filter(
            (code) => code !== "DUPLICATE_IN_BATCH",
          ),
        }) &&
        rows.some((own) => own.id === row.id && saidApart(own, rows));
      if (response.job.rows.some(answered)) {
        // If the connection fails now, the draft already exists.
        acceptJob(response.job);
        response = await send({
          operation: "save",
          id: response.job.id,
          expectedVersion: response.job.version,
          rows: response.job.rows.map((row) =>
            answered(row) ? { ...row, reviewed: true } : row,
          ),
        });
      }
      acceptJob(response.job);
      const ready = response.job.rows.filter(
        (r) =>
          r.selected &&
          !response.job.results.some(
            (result) => result.rowId === r.id && result.status === "persisted",
          ),
      );
      if (
        !ready.length ||
        ready.some(
          (r) =>
            rowErrors(editable(r), session).length ||
            !r.reviewed ||
            ((r.duplicateExpenseIds.length > 0 ||
              r.warnings.includes("DUPLICATE_IN_BATCH")) &&
              !r.keepBoth),
        )
      ) {
        setError(
          "Revisa los campos, advertencias y duplicados indicados antes de agregar los gastos.",
        );
      } else if (direct) {
        await save(response.job);
      } else {
        setReview(true);
      }
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
    }
  }
  function confirm(retry = false) {
    if (busy || (!retry && (!job || !review))) return;
    return save(retry ? null : job);
  }
  /** Without a draft it repeats the operation whose result is unknown. */
  async function save(target: ImportJob | null) {
    const operation = target
      ? {
          key: crypto.randomUUID(),
          command: {
            operation: "confirm" as const,
            id: target.id,
            expectedVersion: target.version,
          },
        }
      : pending;
    if (!session || !operation) return;
    setBusy(true);
    setError("");
    const wasUncertain = uncertain;
    try {
      await rememberPending(
        operation,
        session.csrfToken,
        sessionStorage,
        pendingScope,
      );
      setPending(operation);
      const response = await api<{ job: ImportJob }>("/api/imports", {
        method: "POST",
        headers: requestHeaders(operation.key),
        body: JSON.stringify(operation.command),
      });
      acceptJob(response.job);
      forgetPending(sessionStorage, pendingScope);
      setPending(null);
      setUncertain(false);
      setReview(false);
      const failed = response.job.results.filter(
        (r) => r.status === "failed",
      ).length;
      setMessage(
        failed
          ? `Resultado parcial: ${failed} filas requieren corrección. Las filas guardadas no se volverán a importar.`
          : "Gastos guardados.",
      );
      if (!failed && response.job.state === "persisted" && onSaved) {
        leaving.current = true;
        onSaved();
      }
    } catch (cause) {
      if (
        cause instanceof ApiError &&
        cause.status >= 400 &&
        cause.status < 500 &&
        cause.status !== 429 &&
        (!wasUncertain || cause.code === "STALE_VERSION")
      ) {
        forgetPending(sessionStorage, pendingScope);
        setPending(null);
        setUncertain(false);
        setReview(false);
      } else setUncertain(true);
      fail(cause);
    } finally {
      setBusy(false);
    }
  }
  /** Removes the private draft kept on the server. */
  async function discardJob() {
    if (!job || job.state !== "preview") return true;
    setBusy(true);
    setError("");
    try {
      acceptJob(
        (
          await api<{ job: ImportJob }>("/api/imports", {
            method: "POST",
            headers: requestHeaders(crypto.randomUUID()),
            body: JSON.stringify({
              operation: "cancel",
              id: job.id,
              expectedVersion: job.version,
            }),
          })
        ).job,
      );
      return true;
    } catch (cause) {
      fail(cause);
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function cancel() {
    if (busy || uncertain || review || !(await discardJob())) return;
    leaving.current = true;
    if (onClose) onClose();
    else router.replace(spaceId ? `/espacios/${spaceId}` : "/gastos");
  }
  const open = !job || job.state === "preview";
  // Without the assistant there is nothing to choose.
  const method: Method | null =
    chat === false || (job && !chosen) ? "manual" : chosen;
  const ready = !!session && !loading && chat !== null;
  // A shared one starts with the people: everything else depends on them.
  const peopled = !loose || chosenPeople.length > 0;
  const extras =
    loose && drafts.length && !invalid ? (
      <div className={styles.extras}>
        <button
          type="button"
          className={styles.link}
          disabled={locked || adjusting}
          onClick={() => void copySummary()}
        >
          Copiar resumen para enviar
        </button>
        <button
          type="button"
          className={styles.link}
          disabled={locked || adjusting}
          onClick={() => void keepOwnPart()}
        >
          No llevar la cuenta: guardar solo mi parte
        </button>
      </div>
    ) : null;
  // Pressed while the people were still being saved, or after keeping my part.
  useEffect(() => {
    if (!wanted || adjusting) return;
    const timer = setTimeout(() => {
      setWanted(false);
      void prepare();
    });
    return () => clearTimeout(timer);
  });
  useEffect(() => () => clearTimeout(waiting.current), []);
  /** The same expense, all mine until each one says their share. */
  const candidate =
    session?.participantId &&
    selected.length === 1 &&
    drafts.length === 1 &&
    selected[0].payerId === session.participantId
      ? selected[0]
      : null;
  const alsoPaid = (candidate?.payers ?? []).filter(
    (one) => one.participantId !== candidate?.payerId,
  );
  const whole = candidate
    ? {
        ...candidate,
        payers: undefined,
        beneficiaries: [candidate.payerId],
        among: undefined,
        custom: false,
        customAmounts: {},
        byItem: false,
        parts: undefined,
        splits: equalParts(
          [candidate.payerId],
          candidate.amountText,
          candidate.payerId,
        ),
      }
    : null;
  const canInvite =
    !!whole &&
    !!session &&
    !rowErrors(whole, session).length &&
    itemsGap(whole) === 0n &&
    (!needsAcknowledgement(whole) || whole.reviewed) &&
    !payersProblem(
      candidate!.payers,
      candidate!.amountMinor,
      candidate!.currency,
      () => true,
    );
  const offer = whole ? (
    <InviteOffer
      disabled={locked || adjusting || !canInvite}
      onClick={() => {
        setError("");
        setMessage("");
        setInviting(true);
      }}
    />
  ) : null;
  async function invite(mode: InviteMode, people: number | null) {
    if (!whole || !session || locked) return;
    const row = payload(whole, session);
    const body = JSON.stringify({
      operation: "create",
      description: row.description,
      nameAuto: !!row.nameAuto,
      place: row.place ?? null,
      bank: row.bank ?? null,
      spentOn: row.spentOn,
      amountMinor: row.amountMinor,
      currency: row.currency,
      payerId: row.payerId,
      splits: row.splits,
      ...(row.items ? { items: row.items } : {}),
    });
    // Tried again after losing the answer, it is the same expense.
    if (created.current?.body !== body)
      created.current = { body, key: crypto.randomUUID() };
    if (job && !(await discardJob())) return;
    setJob(null);
    setBusy(true);
    setError("");
    try {
      const { expense } = await api<{ expense: { id: string } }>(
        "/api/expenses",
        {
          method: "POST",
          headers: requestHeaders(created.current.key),
          body,
        },
      );
      try {
        await usersApi(
          "/api/repartos",
          {
            operation: "open",
            expense: expense.id,
            mode,
            people,
            ...(alsoPaid.length ? { payers: alsoPaid } : {}),
          },
          session.csrfToken,
        );
      } catch {
        if (alsoPaid.length) {
          setKeptAsMine(true);
          setError(
            "El gasto ya quedó guardado como tuyo. Inténtalo de nuevo para crear la invitación.",
          );
          setBusy(false);
          return;
        }
        // It is saved as mine: the next page offers to invite again.
      }
      leaving.current = true;
      router.push("/reparto?gasto=" + expense.id);
    } catch (cause) {
      fail(cause);
      setBusy(false);
    }
  }
  const submit = (
    <button
      type="button"
      className={styles.primary}
      disabled={locked || !selected.length || invalid}
      onClick={() => void prepare()}
    >
      {busy ? "Procesando…" : "Revisar y agregar"}
    </button>
  );
  /** The guided steps are under way: what was chosen before moves aside. */
  const guiding =
    method === "ai" && open && (drafts.length > 0 || stage !== "");
  const aside = !guiding || choosing;
  const counter = (question?: string) =>
    account ? (
      <LoosePeople
        people={account.participants.filter(
          (person) => person.id !== account.participantId,
        )}
        chosen={chosenPeople}
        question={question}
        disabled={locked}
        count={count}
        onCount={changeCount}
        onName={namePerson}
      />
    ) : null;
  const confirming = review || uncertain;
  const confirmTitle = uncertain
    ? "Confirmación pendiente de comprobar"
    : selected.length === 1
      ? "Confirmar gasto"
      : "Confirmar gastos";
  const confirmation = (session: Session) => (
    <>
      {uncertain ? (
        <p>
          La conexión se interrumpió. Reintenta la misma confirmación para
          comprobar el resultado sin duplicar gastos.
        </p>
      ) : (
        <>
          <p>
            Se{" "}
            {selected.length === 1
              ? "agregará 1 gasto"
              : `agregarán ${selected.length} gastos`}{" "}
            por {formatMoney(totals.PEN, "PEN")} y{" "}
            {formatMoney(totals.USD, "USD")} en <strong>{spaceName}</strong>.
          </p>
          <ul className={styles.summary}>
            {selected.map((row) => (
              <li key={row.id}>
                <strong>{nameOf(row, hints)}</strong>
                <span>
                  {partMoney(row.amountMinor, row.currency)} · {row.spentOn}
                </span>
                <span>
                  Pagado por{" "}
                  {payerNames(
                    row,
                    (id) =>
                      session.participants.find((p) => p.id === id)
                        ?.displayName ?? "",
                  )}
                </span>
                {!personal ? (
                  <span>Reparto: {splitText(row, session)}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
      <div className={`${styles.actions} ${styles.sticky}`}>
        <button
          type="button"
          className={styles.secondary}
          disabled={busy || uncertain}
          onClick={() => setReview(false)}
        >
          Volver
        </button>
        <button
          type="button"
          className={styles.primary}
          disabled={busy}
          onClick={() => void confirm(uncertain)}
        >
          {busy
            ? "Agregando…"
            : uncertain
              ? "Reintentar la misma confirmación"
              : "Confirmar"}
        </button>
      </div>
    </>
  );
  // Inside the window the confirmation takes the place of the form.
  const replaced = (!!onClose && confirming) || !!inviting;
  const wasReplaced = useRef(false);
  useEffect(() => {
    if (replaced) title.current?.focus();
    else if (wasReplaced.current && modalReturnFocus.current?.isConnected)
      modalReturnFocus.current.focus();
    wasReplaced.current = replaced;
  }, [replaced]);
  const panel = (
    <section
      className={`${styles.panel} ${onClose ? styles.window : ""}`}
      aria-labelledby="expense-entry-title"
    >
      <div className={styles.head}>
        <h2 id="expense-entry-title" ref={title} tabIndex={-1}>
          {inviting
            ? "Invitar a unirse"
            : replaced
              ? confirmTitle
              : "Ingresar gasto"}
        </h2>
        <button
          type="button"
          className={styles.close}
          data-close
          aria-label="Cerrar registro de gastos"
          title="Cerrar"
          disabled={(busy || uncertain) && open}
          onClick={() => void requestClose()}
        >
          <XIcon size={22} aria-hidden="true" />
        </button>
      </div>
      {ready && !replaced && (guiding || !spaces) ? (
        <p className={styles.place}>
          {spaceName}
          {guiding ? (
            <button
              type="button"
              className={styles.link}
              aria-expanded={choosing}
              disabled={locked}
              onClick={() => setChoosing(!choosing)}
            >
              {choosing ? "Ocultar" : "Cambiar"}
              <span className={styles.hidden}>
                {spaces ? " espacio o método" : " método de ingreso"}
              </span>
            </button>
          ) : null}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
      {!loading && !session ? (
        <p>Ingresa con tu PIN para registrar gastos.</p>
      ) : null}
      {job?.state === "persisted" ? (
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.secondary}
            disabled={busy || uncertain}
            onClick={reset}
          >
            Nuevo registro
          </button>
          <Link
            className={styles.link}
            href={spaceId ? `/espacios/${spaceId}` : "/gastos"}
          >
            Ver gastos
          </Link>
        </div>
      ) : null}
      {inviting && whole ? (
        <div className={`${split.sheet} ${split.plain}`}>
          <div className={split.head}>
            <p>
              {nameOf(whole, hints)} ·{" "}
              {partMoney(whole.amountMinor, whole.currency)}
            </p>
          </div>
          <InviteOptions
            hasItems={
              !!savedItems(whole, [whole.payerId])?.some(
                (item) => item.participantIds.length,
              )
            }
            least={Math.max(2, alsoPaid.length + 1)}
            busy={busy}
            onBack={keptAsMine ? undefined : () => setInviting(false)}
            onCreate={(mode, people) => void invite(mode, people)}
          />
        </div>
      ) : null}
      <div
        hidden={replaced}
        className={styles.body}
        data-method={ready && peopled && method ? method : ""}
        data-guiding={guiding}
      >
        <div className={styles.side} hidden={!aside}>
          {spaces ? (
            <label className={styles.space}>
              Espacio
              <select
                ref={picker}
                aria-label="Espacio"
                value={spaceId}
                disabled={locked}
                onChange={(event) => void changeSpace(event.target.value)}
              >
                {spaces.map((space) => (
                  <option key={space.id} value={space.id}>
                    {space.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {!ready && (loading || session) ? (
            <p role="status">Cargando…</p>
          ) : null}
          {home && ready && open ? (
            <fieldset className={styles.whose} disabled={locked}>
              <legend>¿De quién es el gasto?</legend>
              {(
                [
                  [false, "Solo mío"],
                  [true, "Repartir con otras personas"],
                ] as const
              ).map(([value, text]) => (
                <label key={text}>
                  <input
                    type="radio"
                    name="entry-whose"
                    checked={shared === value}
                    onChange={() => share(value)}
                  />
                  {text}
                </label>
              ))}
            </fieldset>
          ) : null}
          {loose && !loading && open && method === "manual" ? counter() : null}
          {ready && peopled && chat && open ? (
            <div
              className={styles.methods}
              role="group"
              aria-labelledby="entry-method"
            >
              <span id="entry-method">¿Cómo quieres ingresarlos?</span>
              <div>
                {(
                  [
                    ["manual", "Manual", "Completa el formulario", NoteIcon],
                    ["ai", "Asistente IA", "Conversa y adjunta", ChatTextIcon],
                  ] as const
                ).map(([value, name, hint, Icon]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={method === value}
                    disabled={locked}
                    onClick={() => {
                      setChosen(value);
                      setChoosing(false);
                      setMessage("");
                      if (value === "ai" && session)
                        setRows((current) =>
                          current.map((row) =>
                            started(row) ? guided(row, session, loose) : row,
                          ),
                        );
                    }}
                  >
                    <strong>
                      <Icon size={18} aria-hidden="true" /> {name}
                    </strong>
                    {method ? null : <span>{hint}</span>}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
        {ready && peopled && method ? (
          <div className={styles.main}>
            {chat && open ? (
              <div hidden={method !== "ai"}>
                <ExpenseChat
                  ref={chatHandle}
                  personal={personal}
                  loose={loose}
                  placeholder={hint}
                  disabled={locked}
                  waiting={adjusting}
                  onSend={sendChat}
                  onRead={askChat}
                  onFound={addFound}
                  onStage={setStage}
                  onClose={() => void requestClose(true)}
                  onTemplate={readTemplate}
                >
                  {drafts.length ? (
                    <ExpenseGuide
                      rows={drafts}
                      session={session}
                      personal={personal}
                      loose={loose}
                      people={loose ? counter("Cantidad de personas") : null}
                      waiting={adjusting}
                      note={note}
                      disabled={locked}
                      adding={busy}
                      invalid={invalid}
                      extras={extras}
                      invite={offer}
                      onHint={setHint}
                      onChange={(next) => {
                        setRows((current) =>
                          current.map((row) =>
                            row.id !== next.id
                              ? row
                              : next.payerId && next.beneficiaries.length
                                ? { ...next, notes: [] }
                                : next,
                          ),
                        );
                        setDirty(true);
                        setError("");
                        setMessage("");
                      }}
                      onRemove={(id) => {
                        setRows((current) =>
                          current.filter((row) => row.id !== id),
                        );
                        setDirty(true);
                      }}
                      onAdd={() => void prepare(true)}
                    />
                  ) : null}
                </ExpenseChat>
              </div>
            ) : null}
            {method === "manual" ? (
              <>
                <fieldset className={styles.rows} disabled={locked}>
                  {rows.map((row, index) => {
                    const number = index + 1;
                    const done = completed.has(row.id);
                    const text = `${nameOf(row, hints)} · ${row.spentOn || "Sin fecha"} · ${partMoney(row.amountMinor, row.currency)}`;
                    const fields = (
                      <ExpenseRow
                        row={row}
                        number={number}
                        session={session}
                        personal={personal}
                        onChange={(values, financial) =>
                          change(row.id, values, financial)
                        }
                      />
                    );
                    return (
                      <article key={row.id}>
                        {rows.length > 1 || done ? (
                          <div className={styles.rowHead}>
                            <h3>
                              Gasto {number}
                              {done ? " · Guardado" : ""}
                            </h3>
                            {!done ? (
                              <button
                                className={styles.link}
                                type="button"
                                disabled={locked || rows.length === 1}
                                aria-label={`Quitar gasto ${number}`}
                                onClick={() => {
                                  setRows((current) =>
                                    current.filter((r) => r.id !== row.id),
                                  );
                                  setDirty(true);
                                }}
                              >
                                Quitar
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                        {done ? (
                          <p>{text}</p>
                        ) : row.imported ? (
                          <details className={styles.folded} open={row.flagged}>
                            <summary>
                              <span>{text}</span>
                              <CaretDownIcon size={18} aria-hidden="true" />
                            </summary>
                            <p>
                              {row.sourceSheet ? `${row.sourceSheet} · ` : ""}
                              Fila {row.sourceRow}
                            </p>
                            {fields}
                          </details>
                        ) : (
                          fields
                        )}
                        {job?.results
                          .filter((result) => result.rowId === row.id)
                          .map((result) => (
                            <p key={result.rowId}>
                              {result.status === "persisted"
                                ? "Gasto guardado."
                                : `No guardado: ${result.code ?? "revisa este gasto"}.`}
                            </p>
                          ))}
                      </article>
                    );
                  })}
                </fieldset>
                {open ? (
                  <>
                    {selected.length > 1 ? (
                      <p className={styles.total}>
                        {selected.length} gastos ·{" "}
                        {(["PEN", "USD"] as const)
                          .filter((currency) => totals[currency])
                          .map((currency) =>
                            formatMoney(totals[currency], currency),
                          )
                          .join(" · ")}
                      </p>
                    ) : null}
                    {offer}
                    <div className={styles.actions}>
                      <button
                        type="button"
                        className={styles.secondary}
                        disabled={locked || rows.length >= 200}
                        onClick={addRow}
                      >
                        <PlusIcon size={18} weight="bold" aria-hidden="true" />{" "}
                        Agregar otro gasto
                      </button>
                      {submit}
                    </div>
                    {extras}
                  </>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
        {ready && peopled && method && open && !guiding ? (
          <div className={styles.template}>
            <p>
              ¿Son muchos? Usa la plantilla Excel
              {method === "ai" ? " y adjúntala aquí" : ""}
            </p>
            <div>
              <a
                className={styles.link}
                aria-label="Descargar plantilla Excel"
                href="/api/imports/template"
                download="plantilla-gastos.xlsx"
              >
                {method === "ai" ? "Descargar plantilla" : "Descargar"}
              </a>
              {method === "manual" ? (
                <button
                  type="button"
                  className={styles.link}
                  disabled={locked}
                  onClick={() => upload.current?.click()}
                >
                  Subir archivo
                </button>
              ) : null}
              <input
                ref={upload}
                type="file"
                hidden
                aria-label="Subir plantilla Excel"
                accept=".xlsx,.csv"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void openFile(file);
                }}
              />
            </div>
            {other && method === "manual" ? (
              <div role="status" className={styles.other}>
                <p>
                  «{other.name}» no es la plantilla. El asistente IA puede
                  interpretarlo.
                </p>
                <button
                  type="button"
                  className={styles.link}
                  onClick={() => {
                    setChosen("ai");
                    chatHandle.current?.attach([other]);
                    setOther(null);
                  }}
                >
                  Pasarlo al asistente IA
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      {!session ? null : onClose ? (
        confirming ? (
          confirmation(session)
        ) : null
      ) : (
        <ExpenseConfirmationModal
          open={confirming}
          locked={busy || uncertain}
          returnFocusRef={modalReturnFocus}
          onCancel={() => setReview(false)}
        >
          <div className={`${styles.panel} ${styles.window}`}>
            <h2 id="confirm-import-title" tabIndex={-1}>
              {confirmTitle}
            </h2>
            {error ? (
              <p className="error" role="alert">
                {error}
              </p>
            ) : null}
            {confirmation(session)}
          </div>
        </ExpenseConfirmationModal>
      )}
    </section>
  );
  return onClose ? panel : <main>{panel}</main>;
}
