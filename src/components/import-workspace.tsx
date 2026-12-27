"use client";
import { canActFor, useSpaceApi } from "./space-client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import ExpenseChat from "./expense-chat";
import chatStyles from "./expense-chat.module.css";
import ExpenseConfirmationModal from "./expense-confirmation-modal";
import ExpenseEntrySurface from "./expense-entry-surface";
import { useTripNavigation, useTripNavigationGuard } from "./trip-navigation";
import {
  csvCandidates,
  parseCsv,
  CSV_LIMITS,
  type CsvHeaderMap,
  type CsvSeparator,
  type CsvTable,
} from "@/domain/csv";
import type {
  ChatExpense,
  ChatReply,
  ChatRequest,
} from "@/domain/expense-chat";
import {
  equalSplit,
  formatMoney,
  parseMoney,
  validateCustomSplit,
  type Currency,
} from "@/domain/money";
import {
  forgetPending,
  recoverPending,
  rememberPending,
  type PendingOperation,
} from "@/domain/pending-operation";
import type { ImportJob, ImportRow } from "@/server/import-contract";

type Session = {
  role: "participant" | "admin";
  participantId: string | null;
  participants: { id: string; displayName: string; managed?: boolean }[];
  csrfToken: string;
};
type ConfirmCommand = {
  operation: "confirm";
  id: string;
  expectedVersion: number;
};
type EditableRow = ImportRow & {
  amountText: string;
  beneficiaries: string[];
  custom: boolean;
  customAmounts: Record<string, string>;
};
type Sheet = { id: string; name: string; table: CsvTable; warnings?: string[] };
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
function decimal(minor: string) {
  if (!/^\d+$/.test(minor)) return "";
  const value = BigInt(minor);
  return `${value / 100n}.${(value % 100n).toString().padStart(2, "0")}`;
}
function partMoney(minor: string | undefined, currency: ImportRow["currency"]) {
  return currency && minor && /^[0-9]{1,20}$/.test(minor)
    ? formatMoney(BigInt(minor), currency)
    : "—";
}
function editable(row: ImportRow): EditableRow {
  let custom = false;
  try {
    const equal = equalSplit(
      BigInt(row.amountMinor),
      row.splits.map((s) => s.participantId),
    );
    custom = equal.some(
      (s) =>
        row.splits.find((v) => v.participantId === s.participantId)
          ?.amountMinor !== s.amountMinor.toString(),
    );
  } catch {
    custom = row.splits.length > 0;
  }
  return {
    ...row,
    amountText: decimal(row.amountMinor),
    beneficiaries: row.splits.map((s) => s.participantId),
    custom,
    customAmounts: Object.fromEntries(
      row.splits.map((s) => [s.participantId, decimal(s.amountMinor)]),
    ),
  };
}
function payload(row: EditableRow): ImportRow {
  return {
    id: row.id,
    description: row.description,
    spentOn: row.spentOn,
    amountMinor: row.amountMinor,
    currency: row.currency,
    payerId: row.payerId,
    splits: row.splits,
    selected: row.selected,
    reviewed: row.reviewed,
    keepBoth: row.keepBoth,
    evidence: row.evidence,
    sourceRow: row.sourceRow,
    ...(row.sourceSheet ? { sourceSheet: row.sourceSheet } : {}),
    warnings: row.warnings,
    duplicateExpenseIds: row.duplicateExpenseIds,
  };
}

function rowErrors(row: EditableRow, session: Session): string[] {
  const errors: string[] = [];
  if (!row.description.trim() || row.description.length > 240)
    errors.push("Falta una descripción de hasta 240 caracteres.");
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(row.spentOn) ||
    row.spentOn < "2000-01-01" ||
    row.spentOn > "2100-12-31" ||
    !Number.isFinite(Date.parse(row.spentOn + "T00:00:00Z")) ||
    new Date(row.spentOn + "T00:00:00Z").toISOString().slice(0, 10) !==
      row.spentOn
  )
    errors.push("Revisa la fecha real en formato AAAA-MM-DD.");
  if (!["PEN", "USD"].includes(row.currency))
    errors.push("Selecciona PEN o USD.");
  if (!session.participants.some((p) => p.id === row.payerId))
    errors.push("Selecciona el pagador.");
  try {
    const amount = parseMoney(row.amountText);
    validateCustomSplit(
      amount,
      row.splits.map((s) => ({
        participantId: s.participantId,
        amountMinor: BigInt(s.amountMinor),
      })),
    );
    if (
      row.splits.length !== row.beneficiaries.length ||
      row.beneficiaries.some(
        (id) => !row.splits.some((part) => part.participantId === id),
      ) ||
      row.splits.some(
        (s) => !session.participants.some((p) => p.id === s.participantId),
      )
    )
      throw new Error();
  } catch {
    errors.push(
      "Revisa el importe y las partes: deben ser positivas y sumar el total al céntimo.",
    );
  }
  return errors;
}
const warningText: Record<string, string> = {
  FORMULA_LIKE_CONTENT:
    "Hay contenido parecido a una fórmula; no se ha ejecutado.",
  OUTSIDE_TRIP_DATES: "La fecha está fuera de las fechas del viaje.",
  NON_EXPENSE_MOVEMENT:
    "El origen no identifica inequívocamente un gasto. Confirma su naturaleza.",
  INCONSISTENT_TOTALS: "El origen presenta totales inconsistentes.",
  REQUIRES_REVIEW: "Requiere revisión humana.",
  TRIP_DATES_NOT_CONFIGURED:
    "Las fechas del viaje no están configuradas: revisa la fecha manualmente.",
  TRIP_DATES_UNKNOWN:
    "Las fechas del viaje no están configuradas: revisa la fecha manualmente.",
  DUPLICATE_IN_BATCH:
    "Otra fila seleccionada de este lote tiene la misma fecha, importe y moneda.",
};
function manualExpense(session: Session, sourceRow = 1): EditableRow {
  const row = editable({
    id: crypto.randomUUID(),
    description: "",
    spentOn: "",
    amountMinor: "",
    currency: "PEN",
    payerId: session.participantId ?? session.participants[0]?.id ?? "",
    splits: [],
    selected: true,
    reviewed: false,
    keepBoth: false,
    evidence: "Entrada manual",
    sourceRow,
    warnings: [],
    duplicateExpenseIds: [],
  });
  row.beneficiaries = session.participants.map((p) => p.id);
  return row;
}
function chatExpense(
  session: Session,
  item: ChatExpense,
  sourceRow: number,
): EditableRow {
  const row = manualExpense(session, sourceRow);
  let amountMinor = "";
  let splits: ImportRow["splits"] = [];
  try {
    const amount = parseMoney(item.amount);
    amountMinor = amount.toString();
    if (!item.customAmounts)
      splits = equalSplit(amount, item.beneficiaries).map((part) => ({
        participantId: part.participantId,
        amountMinor: part.amountMinor.toString(),
      }));
  } catch {}
  if (item.customAmounts)
    splits = item.beneficiaries.map((participantId) => {
      let minor = "";
      try {
        minor = parseMoney(item.customAmounts![participantId] ?? "").toString();
      } catch {}
      return { participantId, amountMinor: minor };
    });
  return {
    ...row,
    description: item.description,
    spentOn: item.spentOn,
    amountText: item.amount,
    amountMinor,
    currency: item.currency,
    payerId: item.payerId,
    beneficiaries: item.beneficiaries,
    custom: item.customAmounts !== null,
    customAmounts: item.customAmounts ?? {},
    splits,
    evidence: "Preparado en el chat",
    warnings: item.warnings,
  };
}
/** Who shares the expense, in words, for the summaries. */
function splitText(row: EditableRow, session: Session) {
  const name = (id: string) =>
    session.participants.find((person) => person.id === id)?.displayName ?? "";
  return row.custom
    ? row.splits
        .map(
          (part) =>
            `${name(part.participantId)} ${partMoney(part.amountMinor, row.currency)}`,
        )
        .join(", ")
    : row.beneficiaries.length === session.participants.length
      ? "Todos, en partes iguales"
      : `${row.beneficiaries.map(name).join(", ")}, en partes iguales`;
}
function needsAcknowledgement(row: EditableRow, sourceType: string) {
  return (
    sourceType !== "manual" ||
    row.warnings.length > 0 ||
    row.duplicateExpenseIds.length > 0
  );
}
export default function ImportWorkspace({
  modal = false,
  spaceId,
  spaceName,
  personal = false,
  onClose,
  onSaved,
  returnFocusRef,
}: {
  modal?: boolean;
  spaceId?: string;
  spaceName?: string;
  personal?: boolean;
  onClose?: () => void;
  onSaved?: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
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
  const [session, setSession] = useState<Session | null>(null);
  const [job, setJob] = useState<ImportJob | null>(null);
  const [rows, setRows] = useState<EditableRow[]>([]);
  const [sourceType, setSourceType] = useState<"manual" | "csv" | "excel">(
    "manual",
  );
  const [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true);
  const [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const [review, setReview] = useState(false);
  const [chat, setChat] = useState(false);
  const modalReturnFocus = useRef<HTMLElement | null>(null);
  const leaving = useRef(false);
  const [pending, setPending] =
    useState<PendingOperation<ConfirmCommand> | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [paste, setPaste] = useState("");
  const [separator, setSeparator] = useState<CsvSeparator>(";");
  const [headers, setHeaders] = useState<CsvHeaderMap>({
    description: "description",
    date: "date",
    amount: "amount",
    currency: "currency",
  });
  const [sheets, setSheets] = useState<Sheet[]>([]),
    [sheetId, setSheetId] = useState("");
  const [excelOpen, setExcelOpen] = useState(false);
  const [sourceNote, setSourceNote] = useState("");
  const [sourceWarnings, setSourceWarnings] = useState<string[]>([]);
  const fail = useCallback(
    (cause: unknown) => {
      if (cause instanceof ApiError && cause.status === 401) {
        expireSession?.();
        setSession(null);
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
    setRows(value.rows.map(editable));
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
        setSession(s);
        if (saved) {
          setPending(saved);
          setUncertain(true);
          const response = await api<{ job: ImportJob }>(
            "/api/imports?id=" + encodeURIComponent(saved.command.id),
          );
          if (active) acceptJob(response.job);
        } else setRows([manualExpense(s)]);
      })
      .catch(fail)
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [acceptJob, api, fail, pendingScope]);
  useEffect(() => {
    let active = true;
    // The form works the same when the assistant is off or cannot be reached.
    void api<{ enabled: boolean }>("/api/chat")
      .then((value) => {
        if (active) setChat(value.enabled === true);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [api]);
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
  useEffect(() => {
    if (loading || !session) return;
    const id = window.location.hash.slice(1);
    if (id === "manual-rows" || id === "prepare-data") {
      const section = document.getElementById(id);
      if (section instanceof HTMLDetailsElement) section.open = true;
      section?.scrollIntoView();
    }
  }, [loading, session]);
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
          (needsAcknowledgement(r, sourceType) && !r.reviewed) ||
          ((r.duplicateExpenseIds.length > 0 ||
            r.warnings.includes("DUPLICATE_IN_BATCH")) &&
            !r.keepBoth),
      )
    : true;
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
    setPaste("");
    setSheetId("");
    setError("");
    setMessage("");
    setSourceNote("");
    setSourceWarnings([]);
    setSheets([]);
  }
  function change(id: string, values: Partial<EditableRow>, financial = true) {
    setRows((current) =>
      current.map((row) =>
        row.id === id
          ? {
              ...row,
              ...values,
              ...(financial ? { reviewed: false, keepBoth: false } : {}),
            }
          : row,
      ),
    );
    setDirty(true);
    setReview(false);
    setError("");
    setMessage("");
  }
  function equalParts(
    row: EditableRow,
    ids: string[],
    amountText = row.amountText,
  ) {
    try {
      return equalSplit(parseMoney(amountText), ids).map((s) => ({
        participantId: s.participantId,
        amountMinor: s.amountMinor.toString(),
      }));
    } catch {
      return [];
    }
  }
  function selectPeople(row: EditableRow, ids: string[]) {
    const customAmounts = { ...row.customAmounts };
    const splits = row.custom
      ? ids.map((participantId) => {
          const text =
            customAmounts[participantId] ??
            decimal(
              row.splits.find((p) => p.participantId === participantId)
                ?.amountMinor ?? "",
            );
          customAmounts[participantId] = text;
          let amountMinor = "";
          try {
            amountMinor = parseMoney(text).toString();
          } catch {}
          return { participantId, amountMinor };
        })
      : equalParts(row, ids);
    change(row.id, { beneficiaries: ids, splits, customAmounts });
  }
  function splitStatus(row: EditableRow) {
    try {
      const total = parseMoney(row.amountText);
      const assigned = row.splits.reduce(
        (sum, part) =>
          sum +
          parseMoney(
            row.customAmounts[part.participantId] ?? decimal(part.amountMinor),
          ),
        0n,
      );
      const difference = total - assigned;
      if (!difference)
        return "Reparto completo: " + partMoney(total.toString(), row.currency);
      return (
        (difference > 0n
          ? "Falta repartir: "
          : "El reparto excede el gasto en: ") +
        partMoney(
          (difference < 0n ? -difference : difference).toString(),
          row.currency,
        )
      );
    } catch {
      return "Introduce importes válidos para repartir el total exacto.";
    }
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
    if (!session || locked) throw new Error("Espera un momento.");
    const saved = rows.filter((row) => completed.has(row.id));
    const drafts = rows.filter(
      (row) =>
        !completed.has(row.id) &&
        (row.description || row.amountText || row.spentOn),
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
          drafts: drafts.map((row): ChatExpense => ({
            description: row.description,
            spentOn: row.spentOn,
            amount: row.amountText.slice(0, 20),
            currency: row.currency,
            payerId: row.payerId,
            beneficiaries: row.beneficiaries,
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
  function applyTable(table: CsvTable, type: "csv" | "excel", sheet?: string) {
    if (!session) return;
    const first = table.rows[0]?.cells.map((cell) =>
      cell.text.trim().toLowerCase(),
    );
    const templateHeaders =
      first?.length === 4 &&
      first.join("|") === "descripción|fecha|importe|moneda";
    const mapping: CsvHeaderMap = templateHeaders
      ? {
          description: "descripción",
          date: "fecha",
          amount: "importe",
          currency: "moneda",
        }
      : headers;
    if (templateHeaders) setHeaders(mapping);
    const preview = csvCandidates(table, mapping);
    const ids = session.participants.map((p) => p.id);
    const next = preview.candidates.map((candidate) => {
      const amount = candidate.amountMinor ?? "";
      let splits: ImportRow["splits"] = [];
      try {
        splits = equalSplit(BigInt(amount), ids).map((s) => ({
          participantId: s.participantId,
          amountMinor: s.amountMinor.toString(),
        }));
      } catch {}
      const value = editable({
        id: crypto.randomUUID(),
        description: candidate.description ?? "",
        spentOn: candidate.date ?? "",
        amountMinor: amount,
        currency: candidate.currency ?? "",
        payerId: session.participantId ?? session.participants[0]?.id ?? "",
        splits,
        selected: false,
        reviewed: false,
        keepBoth: false,
        evidence: Object.entries(candidate.fields)
          .map(
            ([key, cell]) =>
              `${key}: ${cell.literal} (fila ${cell.row}, columna ${cell.columnIndex})`,
          )
          .join("\n")
          .slice(0, 2000),
        sourceRow: candidate.sourceRow,
        ...(sheet ? { sourceSheet: sheet } : {}),
        warnings: candidate.warnings,
        duplicateExpenseIds: [],
      });
      value.beneficiaries = ids;
      if (!amount) value.amountText = candidate.fields.amount.text;
      return value;
    });
    setRows(next);
    setSourceType(type);
    setDirty(true);
    setReview(false);
    setSourceNote(
      `${next.length} candidatos; ${preview.omittedEmptyRows.length} filas vacías omitidas. ${preview.omittedColumns.length ? `Columnas no utilizadas: ${preview.omittedColumns.join(", ")}.` : "Todas las columnas se utilizaron."}`,
    );
    setError("");
  }
  async function openFile(file: File) {
    setBusy(true);
    setError("");
    try {
      if (file.size > CSV_LIMITS.bytes)
        throw new ApiError(400, "El archivo supera el límite de 15 MB.");
      if (/\.csv$/i.test(file.name)) {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(
          await file.arrayBuffer(),
        );
        applyTable(parseCsv(text, separator), "csv");
        setSourceWarnings([]);
        setSheets([]);
      } else if (/\.xlsx$/i.test(file.name)) {
        if (file.size > 4 * 1024 * 1024)
          throw new ApiError(
            400,
            "Excel admite hasta 4 MB en esta carga. Para un libro mayor, guarda la hoja como CSV UTF-8 y cárgala aquí (hasta 15 MB).",
          );
        const result = await api<{ sheets: Sheet[]; warnings?: string[] }>(
          "/api/imports/source",
          {
            method: "POST",
            headers: {
              "Content-Type":
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              "X-CSRF-Token": session?.csrfToken ?? "",
            },
            body: file,
          },
        );
        setSheets(result.sheets);
        setSourceWarnings([
          ...(result.warnings ?? []),
          ...result.sheets.flatMap((sheet) =>
            (sheet.warnings ?? []).map(
              (warning) => `${sheet.name}: ${warning}`,
            ),
          ),
        ]);
        setSheetId(result.sheets[0]?.id ?? "");
        setSourceNote(
          "Selecciona una hoja y confirma el mapeo antes de preparar candidatos. El original se procesa y se descarta; no se adjunta a los gastos.",
        );
      } else
        throw new ApiError(
          400,
          "Selecciona CSV UTF-8 o Excel .xlsx. No se admiten macros ni imágenes.",
        );
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "No se pudo leer el archivo.",
      );
    } finally {
      setBusy(false);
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
              return sourceType === "manual" &&
                !needsAcknowledgement(row, sourceType) &&
                row.selected
                ? { ...value, reviewed: true }
                : value;
            }),
          }
        : {
            operation: "create",
            sourceType,
            rows: rows.map((row) => {
              const value = payload(row);
              return sourceType === "manual" &&
                !needsAcknowledgement(row, sourceType) &&
                row.selected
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
      if (!failed && response.job.state === "persisted" && modal) {
        leaving.current = true;
        onSaved?.();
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
  async function cancel() {
    if (busy || uncertain || review) return;
    if (!job) {
      leaving.current = true;
      if (modal) onClose?.();
      else router.replace(spaceId ? `/espacios/${spaceId}` : "/gastos");
      return;
    }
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
      leaving.current = true;
      if (modal) onClose?.();
      else router.replace(spaceId ? `/espacios/${spaceId}` : "/gastos");
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
    }
  }
  return (
    <ExpenseEntrySurface
      modal={modal}
      reviewing={review || uncertain}
      locked={busy || uncertain}
      onCancel={() => void requestClose()}
      returnFocusRef={returnFocusRef}
    >
      <section
        className="intro entry-intro"
        hidden={modal && (review || uncertain)}
      >
        {!modal ? (
          <Link
            href={spaceId ? `/espacios/${spaceId}` : "/gastos"}
            onNavigate={(event) => {
              if (
                busy ||
                uncertain ||
                review ||
                (dirty &&
                  !window.confirm(
                    "Hay cambios sin guardar. ¿Quieres descartarlos y volver al dashboard?",
                  ))
              )
                event.preventDefault();
            }}
          >
            Volver al dashboard
          </Link>
        ) : null}
        <p className="eyebrow">{spaceName ?? "CUENTAS DEL VIAJE"}</p>
        <h2 id="expense-entry-title" tabIndex={-1}>
          Ingresar gastos
        </h2>
        <p>
          Registra un gasto y confírmalo, o añade más con el botón +. Revisarás
          el reparto antes de guardar.
        </p>
      </section>
      {loading ? <p role="status">Cargando registro de gastos…</p> : null}
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
      {job?.state === "persisted" ? (
        <p>
          <Link
            className="primary-link"
            href={spaceId ? `/espacios/${spaceId}` : "/gastos"}
          >
            Ver gastos en el dashboard
          </Link>
          <button disabled={busy || uncertain} onClick={reset}>
            Nuevo registro
          </button>
        </p>
      ) : null}
      {!loading && !session ? (
        <p>Ingresa con tu PIN para registrar gastos.</p>
      ) : null}
      {session ? (
        <>
          {chat &&
          sourceType === "manual" &&
          (!job || job.state === "preview") ? (
            <div hidden={modal && (review || uncertain)}>
              <ExpenseChat
                personal={personal}
                disabled={locked}
                onSend={sendChat}
              >
                {selected.some((row) => row.description || row.amountText) ? (
                  <div className={chatStyles.drafts}>
                    <h3>Borrador, sin guardar</h3>
                    <ul>
                      {selected.map((row) => (
                        <li key={row.id}>
                          <strong>
                            {row.description || "Sin descripción"} ·{" "}
                            {partMoney(row.amountMinor, row.currency)}
                          </strong>
                          <span>
                            {row.spentOn || "Sin fecha"} · Pagado por{" "}
                            {session.participants.find(
                              (person) => person.id === row.payerId,
                            )?.displayName ?? "—"}
                          </span>
                          {!personal ? (
                            <span>Reparto: {splitText(row, session)}</span>
                          ) : null}
                          {rowErrors(row, session).map((text) => (
                            <span key={text} className={chatStyles.missing}>
                              {text}
                            </span>
                          ))}
                          {row.warnings.length ||
                          row.duplicateExpenseIds.length ? (
                            <span className={chatStyles.missing}>
                              Tiene advertencias: revísalo en el formulario.
                            </span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                    <div className={chatStyles.actions}>
                      <button
                        type="button"
                        disabled={locked || invalid}
                        onClick={() => void prepare()}
                      >
                        Revisar y agregar
                      </button>
                      <button
                        type="button"
                        className={chatStyles.secondary}
                        disabled={locked}
                        onClick={() =>
                          document
                            .getElementById(`description-${selected[0].id}`)
                            ?.focus()
                        }
                      >
                        Editar en el formulario
                      </button>
                    </div>
                  </div>
                ) : null}
              </ExpenseChat>
            </div>
          ) : null}
          <section
            className="settlement entry-manual-section"
            id="manual-rows"
            hidden={modal && (review || uncertain)}
          >
            <h2>Tus gastos</h2>
            <fieldset disabled={locked} style={{ minWidth: 0 }}>
              {rows.map((row, index) => (
                <article
                  className="expense-card entry-expense-card"
                  key={row.id}
                >
                  <div className="entry-card-header">
                    <h3>
                      Gasto {index + 1}
                      {completed.has(row.id) ? " · Guardado" : ""}
                    </h3>
                    {!completed.has(row.id) ? (
                      <button
                        className="entry-remove-expense"
                        type="button"
                        disabled={locked || rows.length === 1}
                        aria-label={`Quitar gasto ${index + 1}`}
                        onClick={() => {
                          setRows((current) =>
                            current.filter((r) => r.id !== row.id),
                          );
                          setDirty(true);
                          setReview(false);
                        }}
                      >
                        Quitar gasto
                      </button>
                    ) : null}
                  </div>
                  {!completed.has(row.id) ? (
                    <>
                      <div className="entry-card-heading-actions">
                        {sourceType !== "manual" ? (
                          <label>
                            <input
                              type="checkbox"
                              aria-label={`Seleccionar gasto ${index + 1}`}
                              checked={row.selected}
                              onChange={(e) =>
                                change(
                                  row.id,
                                  { selected: e.target.checked },
                                  false,
                                )
                              }
                            />{" "}
                            Incluir este gasto
                          </label>
                        ) : null}
                      </div>
                      <div className="entry-expense-fields entry-financial-fields">
                        <label htmlFor={`payer-${row.id}`}>
                          Pagado por
                          <select
                            id={`payer-${row.id}`}
                            aria-label={`Pagado por gasto ${index + 1}`}
                            disabled={
                              session.participants.filter((person) =>
                                canActFor(session, person.id),
                              ).length < 2
                            }
                            value={row.payerId}
                            onChange={(e) =>
                              change(row.id, { payerId: e.target.value })
                            }
                          >
                            {!row.payerId ? (
                              <option value="">Seleccionar</option>
                            ) : null}
                            {session.participants.map((person) => (
                              <option
                                key={person.id}
                                value={person.id}
                                disabled={!canActFor(session, person.id)}
                              >
                                {person.displayName}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label htmlFor={`amount-${row.id}`}>
                          Importe
                          <input
                            id={`amount-${row.id}`}
                            aria-label={`Importe gasto ${index + 1}`}
                            inputMode="decimal"
                            value={row.amountText}
                            onChange={(e) => {
                              const text = e.target.value;
                              let minor = "";
                              try {
                                minor = parseMoney(text).toString();
                              } catch {}
                              change(row.id, {
                                amountText: text,
                                amountMinor: minor,
                                ...(!row.custom
                                  ? {
                                      splits: equalParts(
                                        row,
                                        row.beneficiaries,
                                        text,
                                      ),
                                    }
                                  : {}),
                              });
                            }}
                          />
                        </label>
                        <label htmlFor={`currency-${row.id}`}>
                          Moneda
                          <select
                            id={`currency-${row.id}`}
                            aria-label={`Moneda gasto ${index + 1}`}
                            value={row.currency}
                            onChange={(e) =>
                              change(row.id, {
                                currency: e.target.value as Currency,
                              })
                            }
                          >
                            <option value="">Seleccionar</option>
                            <option>PEN</option>
                            <option>USD</option>
                          </select>
                        </label>
                      </div>
                      <div className="entry-expense-fields entry-description-fields">
                        <label htmlFor={`date-${row.id}`}>
                          Fecha
                          <input
                            id={`date-${row.id}`}
                            aria-label={`Fecha gasto ${index + 1}`}
                            type="date"
                            min="2000-01-01"
                            max="2100-12-31"
                            value={row.spentOn}
                            onChange={(e) =>
                              change(row.id, { spentOn: e.target.value })
                            }
                          />
                        </label>
                        <label htmlFor={`description-${row.id}`}>
                          Descripción
                          <input
                            id={`description-${row.id}`}
                            aria-label={`Descripción gasto ${index + 1}`}
                            maxLength={240}
                            value={row.description}
                            onChange={(e) =>
                              change(row.id, { description: e.target.value })
                            }
                          />
                        </label>
                      </div>
                    </>
                  ) : (
                    <p>
                      {row.description} · {row.spentOn} ·{" "}
                      {partMoney(row.amountMinor, row.currency)}
                    </p>
                  )}
                  {sourceType !== "manual" ? (
                    <details>
                      <summary>Origen y evidencia de gasto {index + 1}</summary>
                      <p>
                        {row.sourceSheet ? `Hoja ${row.sourceSheet} · ` : ""}
                        Fila de origen {row.sourceRow}
                      </p>
                      <pre className="literal">{row.evidence}</pre>
                    </details>
                  ) : null}
                  {!completed.has(row.id) ? (
                    <>
                      <label
                        className="entry-split-mode"
                        hidden={personal}
                        htmlFor={`split-mode-${row.id}`}
                      >
                        Tipo de reparto
                        <select
                          id={`split-mode-${row.id}`}
                          aria-label={`Tipo de reparto gasto ${index + 1}`}
                          value={row.custom ? "custom" : "equal"}
                          onChange={(e) => {
                            const custom = e.target.value === "custom";
                            const splits = custom
                              ? row.splits
                              : equalParts(row, row.beneficiaries);
                            change(row.id, {
                              custom,
                              splits,
                              customAmounts: Object.fromEntries(
                                splits.map((part) => [
                                  part.participantId,
                                  decimal(part.amountMinor),
                                ]),
                              ),
                            });
                          }}
                        >
                          <option value="equal">Equitativo</option>
                          <option value="custom">Personalizado</option>
                        </select>
                      </label>
                      {!row.custom ? (
                        <details
                          className="entry-people-picker"
                          hidden={personal}
                        >
                          <summary
                            aria-label={`Repartir entre gasto ${index + 1}`}
                          >
                            Repartir entre ·{" "}
                            {row.beneficiaries.length ===
                            session.participants.length
                              ? "Todos"
                              : `${row.beneficiaries.length} personas`}
                          </summary>
                          <label className="person">
                            <span>Seleccionar todos</span>
                            <input
                              type="checkbox"
                              aria-label={`Seleccionar todos gasto ${index + 1}`}
                              checked={
                                row.beneficiaries.length ===
                                session.participants.length
                              }
                              onChange={(e) =>
                                selectPeople(
                                  row,
                                  e.target.checked
                                    ? session.participants.map(
                                        (person) => person.id,
                                      )
                                    : [],
                                )
                              }
                            />
                          </label>
                          {session.participants.map((person) => (
                            <label className="person" key={person.id}>
                              <span>{person.displayName}</span>
                              <input
                                type="checkbox"
                                aria-label={`${person.displayName} en gasto ${index + 1}`}
                                checked={row.beneficiaries.includes(person.id)}
                                onChange={(e) =>
                                  selectPeople(
                                    row,
                                    e.target.checked
                                      ? [...row.beneficiaries, person.id]
                                      : row.beneficiaries.filter(
                                          (id) => id !== person.id,
                                        ),
                                  )
                                }
                              />
                            </label>
                          ))}
                        </details>
                      ) : null}
                      <fieldset className="entry-shares" hidden={personal}>
                        <legend>
                          {row.custom
                            ? "Repartir entre"
                            : "Importes por persona"}
                        </legend>
                        {session.participants
                          .filter(
                            (person) =>
                              row.custom ||
                              row.beneficiaries.includes(person.id),
                          )
                          .map((person) => (
                            <div
                              className="person entry-person-share"
                              key={person.id}
                            >
                              {row.custom ? (
                                <label>
                                  <input
                                    type="checkbox"
                                    aria-label={`${person.displayName} en gasto ${index + 1}`}
                                    checked={row.beneficiaries.includes(
                                      person.id,
                                    )}
                                    onChange={(e) =>
                                      selectPeople(
                                        row,
                                        e.target.checked
                                          ? [...row.beneficiaries, person.id]
                                          : row.beneficiaries.filter(
                                              (id) => id !== person.id,
                                            ),
                                      )
                                    }
                                  />
                                  {person.displayName}
                                </label>
                              ) : (
                                <span>{person.displayName}</span>
                              )}
                              <input
                                className="custom-amount"
                                aria-label={`Parte de ${person.displayName} gasto ${index + 1}`}
                                inputMode="decimal"
                                maxLength={15}
                                readOnly={!row.custom}
                                disabled={
                                  !row.beneficiaries.includes(person.id)
                                }
                                value={
                                  row.custom
                                    ? (row.customAmounts[person.id] ??
                                      decimal(
                                        row.splits.find(
                                          (part) =>
                                            part.participantId === person.id,
                                        )?.amountMinor ?? "",
                                      ))
                                    : decimal(
                                        row.splits.find(
                                          (part) =>
                                            part.participantId === person.id,
                                        )?.amountMinor ?? "",
                                      )
                                }
                                onChange={(e) => {
                                  let amountMinor = "";
                                  try {
                                    amountMinor = parseMoney(
                                      e.target.value,
                                    ).toString();
                                  } catch {}
                                  change(row.id, {
                                    customAmounts: {
                                      ...row.customAmounts,
                                      [person.id]: e.target.value,
                                    },
                                    splits: [
                                      ...row.splits.filter(
                                        (part) =>
                                          part.participantId !== person.id,
                                      ),
                                      { participantId: person.id, amountMinor },
                                    ],
                                  });
                                }}
                              />
                            </div>
                          ))}
                      </fieldset>
                      {row.custom ? (
                        <p role="status" className="entry-split-status">
                          {splitStatus(row)}. El reparto debe sumar exactamente
                          el importe del gasto.
                        </p>
                      ) : null}
                      {(row.description || row.amountText || row.spentOn) &&
                      rowErrors(row, session).length ? (
                        <ul className="error">
                          {rowErrors(row, session).map((text) => (
                            <li key={text}>{text}</li>
                          ))}
                        </ul>
                      ) : null}
                      {row.warnings.length ? (
                        <ul>
                          {row.warnings.map((code) => (
                            <li key={code}>{warningText[code] ?? code}</li>
                          ))}
                        </ul>
                      ) : null}
                      {row.duplicateExpenseIds.length ||
                      row.warnings.includes("DUPLICATE_IN_BATCH") ? (
                        <div className="notice">
                          <p>
                            Hay posibles duplicados por fecha, importe y moneda:{" "}
                            {row.duplicateExpenseIds.length} gastos existentes
                            {row.warnings.includes("DUPLICATE_IN_BATCH")
                              ? " y otras filas de este lote"
                              : ""}
                            . Revisa las coincidencias antes de conservar ambos.
                          </p>
                          <label>
                            <input
                              type="checkbox"
                              checked={row.keepBoth}
                              onChange={(e) =>
                                change(
                                  row.id,
                                  {
                                    keepBoth: e.target.checked,
                                    reviewed: false,
                                  },
                                  false,
                                )
                              }
                            />
                            Mantener ambos en gasto {index + 1}
                          </label>
                        </div>
                      ) : null}
                      {needsAcknowledgement(row, sourceType) ? (
                        <label className="person">
                          <span>
                            He revisado datos, reparto y advertencias del gasto{" "}
                            {index + 1}; representa un gasto.
                          </span>
                          <input
                            type="checkbox"
                            aria-label={`He revisado gasto ${index + 1}`}
                            checked={row.reviewed}
                            onChange={(e) =>
                              change(
                                row.id,
                                { reviewed: e.target.checked },
                                false,
                              )
                            }
                          />
                        </label>
                      ) : null}
                    </>
                  ) : null}
                  {job?.results
                    .filter((result) => result.rowId === row.id)
                    .map((result) => (
                      <p key={result.rowId}>
                        {result.status === "persisted"
                          ? "Gasto guardado."
                          : `No guardada: ${result.code ?? "revisa esta fila"}.`}
                      </p>
                    ))}
                </article>
              ))}
            </fieldset>
            <button
              className="entry-add-expense"
              aria-label="Añadir otro gasto"
              disabled={locked || rows.length >= 200}
              onClick={addRow}
            >
              <span aria-hidden="true">+</span> Añadir otro gasto
            </button>
            <div className="notice">
              <strong>
                {selected.length}{" "}
                {selected.length === 1
                  ? "gasto para registrar"
                  : "gastos para registrar"}
              </strong>
              <p>
                PEN: {formatMoney(totals.PEN, "PEN")} · USD:{" "}
                {formatMoney(totals.USD, "USD")}
              </p>
            </div>
            <div className="actions">
              <button
                disabled={locked || !selected.length || invalid}
                onClick={() => void prepare()}
              >
                {busy ? "Procesando…" : "Agregar"}
              </button>
              <button
                disabled={
                  locked ||
                  job?.state === "persisted" ||
                  job?.state === "cancelled" ||
                  job?.state === "expired"
                }
                onClick={() => void requestClose()}
              >
                Cancelar
              </button>
            </div>
          </section>
          <ExpenseConfirmationModal
            inline={modal}
            open={review || uncertain}
            locked={busy || uncertain}
            returnFocusRef={modalReturnFocus}
            onCancel={() => setReview(false)}
          >
            <h2 id="confirm-import-title" tabIndex={-1}>
              {uncertain
                ? "Confirmación pendiente de comprobar"
                : selected.length === 1
                  ? "Confirmar gasto"
                  : "Confirmar gastos"}
            </h2>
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
                  {formatMoney(totals.USD, "USD")}.
                </p>
                <ul className="entry-confirmation-summary">
                  {selected.map((row) => (
                    <li key={row.id}>
                      <strong>{row.description}</strong>
                      <span>
                        {partMoney(row.amountMinor, row.currency)} ·{" "}
                        {row.spentOn}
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
            {error ? (
              <p className="error" role="alert">
                {error}
              </p>
            ) : null}
            <div className="actions">
              <button disabled={busy} onClick={() => void confirm(uncertain)}>
                {busy
                  ? "Agregando…"
                  : uncertain
                    ? "Reintentar la misma confirmación"
                    : "Confirmar"}
              </button>
              <button
                disabled={busy || uncertain}
                onClick={() => setReview(false)}
              >
                Cancelar
              </button>
            </div>
          </ExpenseConfirmationModal>
          {!job || job.state === "preview" ? (
            <details
              className="entry-excel-secondary"
              hidden={modal && (review || uncertain)}
              id="prepare-data"
              open={excelOpen}
              onToggle={(event) => setExcelOpen(event.currentTarget.open)}
            >
              <summary>¿Prefieres usar Excel?</summary>
              <h2>Importar desde Excel o CSV</h2>
              <p>
                ¿Prefieres llenar tus gastos en Excel y subirlos? Descarga la
                plantilla.
              </p>
              <p>
                <a
                  href="/api/imports/template"
                  download="plantilla-gastos-cusco.xlsx"
                >
                  Descargar plantilla Excel
                </a>
              </p>
              <p>
                Completa la hoja Gastos y cárgala aquí. Revisarás el reparto
                antes de guardar. La plantilla incluye instrucciones.
              </p>
              {sourceType === "manual" &&
              rows.some((r) => r.description || r.spentOn || r.amountText) ? (
                <p className="notice">
                  Para cargar un archivo, termina este registro o descarta sus
                  cambios primero.
                </p>
              ) : null}
              <fieldset
                disabled={
                  locked ||
                  !!job ||
                  rows.some((r) => r.description || r.spentOn || r.amountText)
                }
              >
                <p>
                  CSV (hasta 15 MB) se procesa en este navegador. Excel (hasta 4
                  MB) se procesa en el servidor, sin ejecutar fórmulas ni
                  macros; se descarta el archivo original al terminar. Solo el
                  contenido necesario para confirmar los gastos se guarda de
                  forma privada.
                </p>
                <div className="filters">
                  <label htmlFor="import-separator">
                    Separador CSV
                    <select
                      id="import-separator"
                      value={separator}
                      onChange={(e) =>
                        setSeparator(e.target.value as CsvSeparator)
                      }
                    >
                      <option value=";">Punto y coma</option>
                      <option value=",">Coma</option>
                      <option value={"\t"}>Tabulación</option>
                    </select>
                  </label>
                  {(["description", "date", "amount", "currency"] as const).map(
                    (field) => (
                      <label key={field} htmlFor={`import-column-${field}`}>
                        Columna{" "}
                        {
                          {
                            description: "descripción",
                            date: "fecha",
                            amount: "importe",
                            currency: "moneda",
                          }[field]
                        }
                        <input
                          id={`import-column-${field}`}
                          value={headers[field]}
                          onChange={(e) =>
                            setHeaders((current) => ({
                              ...current,
                              [field]: e.target.value,
                            }))
                          }
                        />
                      </label>
                    ),
                  )}
                </div>
                <label htmlFor="import-file">
                  Archivo CSV o Excel
                  <input
                    id="import-file"
                    type="file"
                    accept=".csv,.xlsx"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void openFile(file);
                      e.target.value = "";
                    }}
                  />
                </label>
                {sheets.length ? (
                  <div className="filters">
                    <label htmlFor="import-sheet">
                      Hoja Excel
                      <select
                        id="import-sheet"
                        value={sheetId}
                        onChange={(e) => setSheetId(e.target.value)}
                      >
                        {sheets.map((sheet) => (
                          <option key={sheet.id} value={sheet.id}>
                            {sheet.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      onClick={() => {
                        try {
                          const sheet = sheets.find((s) => s.id === sheetId);
                          if (sheet)
                            applyTable(sheet.table, "excel", sheet.name);
                        } catch (cause) {
                          setError(
                            cause instanceof Error
                              ? cause.message
                              : "No se pudo interpretar la hoja.",
                          );
                        }
                      }}
                    >
                      Preparar hoja seleccionada
                    </button>
                  </div>
                ) : null}
                <label htmlFor="import-paste">
                  Pegar tabla con encabezados
                  <textarea
                    id="import-paste"
                    rows={5}
                    value={paste}
                    maxLength={1000000}
                    onChange={(e) => setPaste(e.target.value)}
                    placeholder={
                      "description\tdate\tamount\tcurrency\nCena\t2026-01-01\t100.00\tPEN"
                    }
                    style={{ display: "block", width: "100%" }}
                  />
                </label>
                <button
                  onClick={() => {
                    try {
                      applyTable(parseCsv(paste, "\t"), "csv");
                      setSheets([]);
                    } catch (cause) {
                      setError(
                        cause instanceof Error
                          ? cause.message
                          : "No se pudo interpretar la tabla.",
                      );
                    }
                  }}
                >
                  Preparar datos pegados
                </button>
              </fieldset>
              <p className="hint">
                Fechas AAAA-MM-DD; importes decimales sin símbolo ni separador
                de miles; moneda explícita PEN o USD. Máximo 200 filas
                candidatas por lote.
              </p>
              {sourceNote ? (
                <p role="status">
                  {sourceNote} La evidencia temporal de cada fila se limita a
                  2.000 caracteres.
                </p>
              ) : null}
              {sourceWarnings.length ? (
                <ul>
                  {sourceWarnings.map((warning, index) => (
                    <li key={index}>{warning}</li>
                  ))}
                </ul>
              ) : null}
            </details>
          ) : null}
        </>
      ) : null}
      <footer>REGISTRO DE GASTOS</footer>
    </ExpenseEntrySurface>
  );
}
