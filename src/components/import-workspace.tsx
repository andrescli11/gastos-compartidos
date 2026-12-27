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
import ExpenseChat, { type ChatHandle } from "./expense-chat";
import ExpenseConfirmationModal from "./expense-confirmation-modal";
import ExpenseRow, {
  chatExpense,
  readingSplit,
  decimal,
  editable,
  equalParts,
  manualExpense,
  needsAcknowledgement,
  partMoney,
  payload,
  rowErrors,
  splitText,
  started,
  type EditableRow,
  type Session,
} from "./expense-row";
import LoosePeople, { unnamed } from "./loose-people";
import { useTripNavigation, useTripNavigationGuard } from "./trip-navigation";
import { parseCsv, CSV_LIMITS, CsvError, type CsvTable } from "@/domain/csv";
import {
  CHAT_LIMITS,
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
import type { ImportJob } from "@/server/import-contract";
import styles from "./expense-entry.module.css";

type Method = "manual" | "ai";
/** What survives when the space changes: people and splits belong to each space. */
export type EntryCarry = {
  method: Method | null;
  /** Everything was reviewed before moving: go straight to the confirmation. */
  review?: boolean;
  rows: Pick<
    EditableRow,
    "description" | "spentOn" | "amountText" | "amountMinor" | "currency"
  >[];
};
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
/** Only the chosen people take part in a one-off expense. */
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
      body: JSON.stringify({ operation: "loose", ...command }),
    })
  ).people;
}
export default function ImportWorkspace({
  spaceId,
  spaceName,
  personal = false,
  loose = false,
  spaces,
  carry,
  onSpaceChange,
  onClose,
  onSaved,
}: {
  spaceId?: string;
  spaceName: string;
  personal?: boolean;
  /** One-off expenses with people without access, chosen for each one. */
  loose?: boolean;
  /** On the home page the space is chosen here. */
  spaces?: { id: string; name: string; personal?: boolean }[];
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
  const chosenPeople = picked.filter((id) => id !== account?.participantId);
  const session = useMemo(
    () => (account && loose ? taking(account, picked) : account),
    [account, loose, picked],
  );
  /** The latest group, for changes that wait for the previous one. */
  const group = useRef<string[]>([]);
  const ledger = useRef<Session | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const waiting = useRef<number | undefined>(undefined);
  const [count, setCount] = useState(2);
  const [settling, setSettling] = useState(0);
  const [wanted, setWanted] = useState(false);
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
  /** Null until known. */
  const [chat, setChat] = useState<boolean | null>(null);
  const [chosen, setChosen] = useState<Method | null>(carry?.method ?? null);
  /** A file that is not the template, offered to the assistant. */
  const [other, setOther] = useState<File | null>(null);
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
        reading: current.find((old) => old.id === row.id)?.reading,
      })),
    );
    if (ledger.current) {
      // A recovered draft brings back the people it was shared with.
      const all = new Set([
        ...group.current,
        ...value.rows.flatMap((row) => [
          row.payerId,
          ...row.splits.map((part) => part.participantId),
        ]),
      ]);
      all.delete(ledger.current.participantId ?? "");
      group.current = [...all];
      setPicked(group.current);
      setCount(group.current.length + 1);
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
        // Two people until told otherwise: nobody has to be named.
        let first: string[] = [];
        if (loose && !saved) {
          first = await loosePeople(api, s.csrfToken, {
            names: [],
            unnamed: 1,
          });
          s = await api<Session>("/api/session");
          if (!active) return;
        }
        if (loose) {
          ledger.current = s;
          group.current = first;
          setPicked(first);
        }
        setAccount(s);
        if (saved) {
          setPending(saved);
          setUncertain(true);
          const response = await api<{ job: ImportJob }>(
            "/api/imports?id=" + encodeURIComponent(saved.command.id),
          );
          if (active) acceptJob(response.job);
        } else {
          const start = loose ? taking(s, first) : s;
          setRows(
            initial.current?.rows.length
              ? initial.current.rows.map((values, index) => {
                  const row = manualExpense(start, index + 1);
                  return {
                    ...row,
                    ...values,
                    splits: equalParts(row.beneficiaries, values.amountText),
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
  }, [acceptJob, api, fail, loose, pendingScope]);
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
    if (!hasUnsaved && !busy && !uncertain && !review) return;
    const handler = (event: BeforeUnloadEvent) => {
      if (leaving.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [hasUnsaved, busy, uncertain, review]);
  useTripNavigationGuard(() => {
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
  async function requestClose() {
    if (busy || uncertain) return;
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
    busy || uncertain || review || (!!job && job.state !== "preview");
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
          ...("splits" in values || "amountText" in values
            ? { reading: undefined }
            : {}),
        };
        return next.payerId && next.beneficiaries.length
          ? { ...next, notes: [] }
          : next;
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
        const reading = row.reading && {
          ...row.reading,
          parts: row.reading.parts.map((part) => ({
            ...part,
            people: part.people.map(now),
          })),
        };
        const payerId = now(row.payerId);
        const changed = {
          ...row,
          reading,
          beneficiaries,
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
            : equalParts(beneficiaries, row.amountText),
          reviewed: false,
          keepBoth: false,
        };
        // The assistant's split is worked out again for whoever is left.
        return reading
          ? { ...changed, ...readingSplit(row.amountText, reading, next) }
          : changed;
      }),
    );
    setReview(false);
    setError("");
    setMessage("");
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
  /** The model only fills this form: saving still needs Agregar and Confirmar. */
  async function sendChat(turn: Omit<ChatRequest, "drafts">) {
    if (!session || locked || adjusting) throw new Error("Espera un momento.");
    const saved = rows.filter((row) => completed.has(row.id));
    const drafts = rows.filter((row) => !completed.has(row.id) && started(row));
    if (drafts.length > CHAT_LIMITS.expenses)
      throw new Error(
        `El asistente trabaja con hasta ${CHAT_LIMITS.expenses} gastos a la vez. Corrige estos con «Editar».`,
      );
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const reply = await api<ChatReply>("/api/chat", {
        method: "POST",
        headers: requestHeaders(crypto.randomUUID()),
        signal: AbortSignal.timeout(62000),
        body: JSON.stringify({
          ...turn,
          ...(loose ? { people: chosenPeople } : {}),
          drafts: drafts.map((row): ChatExpense => ({
            description: row.description,
            spentOn: row.spentOn,
            amount: row.amountText.slice(0, 20),
            currency: row.currency,
            payerId: row.payerId,
            beneficiaries: row.beneficiaries,
            reading: row.reading,
            customAmounts: row.custom
              ? Object.fromEntries(
                  row.beneficiaries.map((id) => [
                    id,
                    (row.customAmounts[id] ?? "").slice(0, 20),
                  ]),
                )
              : null,
            warnings: row.warnings.filter(
              (code): code is ChatExpense["warnings"][number] =>
                code === "NON_EXPENSE_MOVEMENT" ||
                code === "INCONSISTENT_TOTALS",
            ),
          })),
        } satisfies ChatRequest),
      });
      if (drafts.length || reply.expenses.length) {
        const start = Math.max(0, ...saved.map((row) => row.sourceRow)) + 1;
        const next = reply.expenses.map((item, index) =>
          chatExpense(session, item, start + index),
        );
        setRows([
          ...saved,
          ...(next.length || saved.length
            ? next
            : [manualExpense(session, start)]),
        ]);
        setSourceType(job?.sourceType ?? "manual");
        setDirty(true);
      }
      return reply;
    } catch (cause) {
      if (cause instanceof ApiError) {
        if (cause.status === 401) fail(cause);
        throw cause;
      }
      throw new Error("No se pudo conectar. Inténtalo de nuevo.");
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
            splits: equalParts(beneficiaries, amountText),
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
        return row;
      },
    );
    setRows((current) => [...keep(current), ...next]);
    setSourceType(job?.sourceType ?? type);
    setDirty(true);
    setReview(false);
    setOther(null);
    const flagged = next.filter((row) => row.flagged).length;
    return `Leí la plantilla: ${next.length === 1 ? "1 gasto" : `${next.length} gastos`}. ${
      flagged
        ? `${flagged === 1 ? "Hay 1 que necesita" : `Hay ${flagged} que necesitan`} una corrección.`
        : "Revísalos y agrégalos."
    }`;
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
        .map(({ description, spentOn, amountText, amountMinor, currency }) => ({
          description,
          spentOn,
          amountText,
          amountMinor,
          currency,
        })),
    });
  }
  const own = spaces?.find((space) => space.personal);
  /** Nobody owes anything: only my part is recorded, in Personal. */
  async function keepOwnPart() {
    if (locked || invalid || !own || !onSpaceChange) return;
    const mine = drafts.map((row) => ({
      row,
      part: row.splits.find(
        (part) => part.participantId === session?.participantId,
      )?.amountMinor,
    }));
    const without = mine.find(({ part }) => !part);
    if (without) {
      setError(
        `No tienes una parte en «${without.row.description}». Quítalo o guárdalo completo.`,
      );
      return;
    }
    if (job && !(await discardJob())) return;
    onSpaceChange(own.id, {
      method: "manual",
      review: true,
      rows: mine.map(({ row, part }) => ({
        description: `${row.description.trim().slice(0, 229)} (mi parte)`,
        spentOn: row.spentOn,
        amountText: decimal(part!),
        amountMinor: part!,
        currency: row.currency,
      })),
    });
  }
  async function copySummary() {
    if (!session) return;
    const name = (id: string) =>
      session.participants.find((person) => person.id === id)?.displayName;
    const text = drafts
      .map((row) =>
        [
          `${row.description} (${row.spentOn}): ${partMoney(row.amountMinor, row.currency)}, pagó ${name(row.payerId)}`,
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
  async function prepare() {
    if (adjusting) {
      setWanted(true);
      return;
    }
    if (!session || locked || !selected.length || invalid) return;
    modalReturnFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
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
              const value = payload(row);
              return !needsAcknowledgement(row) && row.selected
                ? { ...value, reviewed: true }
                : value;
            }),
          }
        : {
            operation: "create",
            sourceType,
            rows: rows.map((row) => {
              const value = payload(row);
              return !needsAcknowledgement(row) && row.selected
                ? { ...value, reviewed: true }
                : value;
            }),
          };
      const response = await api<{ job: ImportJob }>("/api/imports", {
        method: "POST",
        headers: requestHeaders(crypto.randomUUID()),
        body: JSON.stringify(command),
      });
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
      } else {
        setReview(true);
      }
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
    }
  }
  async function confirm(retry = false) {
    if (!session || busy || (!retry && (!job || !review))) return;
    const operation = retry
      ? pending
      : job
        ? {
            key: crypto.randomUUID(),
            command: {
              operation: "confirm" as const,
              id: job.id,
              expectedVersion: job.version,
            },
          }
        : null;
    if (!operation) return;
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
  function edit(id: string) {
    setChosen("manual");
    requestAnimationFrame(() => {
      const field = document.getElementById(`description-${id}`);
      const card = field?.closest("details");
      if (card) card.open = true;
      field?.focus();
    });
  }
  const open = !job || job.state === "preview";
  // Without the assistant there is nothing to choose.
  const method: Method | null =
    chat === false || (job && !chosen) ? "manual" : chosen;
  const ready = !!session && !loading && chat !== null;
  // A one-off expense starts with the people: everything else depends on them.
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
        {own ? (
          <button
            type="button"
            className={styles.link}
            disabled={locked || adjusting}
            onClick={() => void keepOwnPart()}
          >
            No llevar la cuenta: guardar solo mi parte
          </button>
        ) : null}
      </div>
    ) : null;
  // Moved here with everything reviewed: only the confirmation is missing.
  useEffect(() => {
    if (!initial.current?.review || !ready || !rows.length) return;
    initial.current = { ...initial.current, review: false };
    void prepare();
  });
  // Pressed while the people were still being saved.
  useEffect(() => {
    if (!wanted || adjusting) return;
    const timer = setTimeout(() => {
      setWanted(false);
      void prepare();
    });
    return () => clearTimeout(timer);
  });
  useEffect(() => () => clearTimeout(waiting.current), []);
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
                <strong>{row.description}</strong>
                <span>
                  {partMoney(row.amountMinor, row.currency)} · {row.spentOn}
                </span>
                <span>
                  Pagado por{" "}
                  {
                    session.participants.find((p) => p.id === row.payerId)
                      ?.displayName
                  }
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
  const replaced = !!onClose && confirming;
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
          {replaced ? confirmTitle : "Ingresar gastos"}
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
      <div
        hidden={replaced}
        className={styles.body}
        data-method={ready && peopled && method ? method : ""}
      >
        <div className={styles.side}>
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
          {loose && account && !loading && open ? (
            <LoosePeople
              people={account.participants.filter(
                (person) => person.id !== account.participantId,
              )}
              chosen={chosenPeople}
              disabled={locked}
              count={count}
              onCount={changeCount}
              onName={namePerson}
            />
          ) : null}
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
                      setMessage("");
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
                  disabled={locked}
                  waiting={adjusting}
                  onSend={sendChat}
                  onTemplate={readTemplate}
                >
                  {drafts.length ? (
                    <div className={styles.drafts}>
                      <h3>Borrador, sin guardar</h3>
                      <ul>
                        {drafts.map((row) => (
                          <li key={row.id}>
                            <strong>
                              <span>
                                {row.description || "Sin descripción"}
                              </span>
                              <span>
                                {partMoney(row.amountMinor, row.currency)}
                              </span>
                            </strong>
                            <span>
                              {row.spentOn || "Sin fecha"} · Pagado por{" "}
                              {session.participants.find(
                                (person) => person.id === row.payerId,
                              )?.displayName ?? "—"}
                            </span>
                            {!personal && row.beneficiaries.length ? (
                              <span>Reparto: {splitText(row, session)}</span>
                            ) : null}
                            {[...row.notes, ...rowErrors(row, session)].map(
                              (text) => (
                                <span key={text} className={styles.missing}>
                                  {text}
                                </span>
                              ),
                            )}
                            {needsAcknowledgement(row) && !row.reviewed ? (
                              <span className={styles.missing}>
                                Tiene advertencias: revísalo con «Editar».
                              </span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                      <div className={styles.actions}>
                        <button
                          type="button"
                          className={styles.secondary}
                          disabled={locked}
                          onClick={() =>
                            edit(
                              (
                                drafts.find(
                                  (row) =>
                                    row.flagged ||
                                    rowErrors(row, session).length,
                                ) ?? drafts[0]
                              ).id,
                            )
                          }
                        >
                          Editar
                        </button>
                        {submit}
                      </div>
                      {extras}
                    </div>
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
                    const text = `${row.description || "Sin descripción"} · ${row.spentOn || "Sin fecha"} · ${partMoney(row.amountMinor, row.currency)}`;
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
        {ready && peopled && method && open ? (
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
