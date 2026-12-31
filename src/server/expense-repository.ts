import { createHash } from "node:crypto";
import type { Cover } from "../domain/money.ts";
import { PAYER_LIMIT, type Paid } from "../domain/payers.ts";
import { validItems, type ExpenseItem } from "../domain/expense-items.ts";
import {
  validBank,
  validPlace,
  type BankNote,
} from "../domain/expense-source.ts";
if (typeof window !== "undefined")
  throw new Error("Módulo exclusivo del servidor.");

export type ExpenseSplitRecord = { participantId: string; amountMinor: string };
export type ExpenseRecord = {
  id: string;
  payerId: string;
  description: string;
  spentOn: string;
  amountMinor: string;
  currency: "PEN" | "USD";
  source: "manual" | "bulk" | "csv" | "excel" | "image";
  state: "active" | "voided";
  version: number;
  splits: ExpenseSplitRecord[];
  /** What each one put, when several paid. Null only in a command. */
  payers?: Paid[] | null;
  /** What was bought and who pays each thing; editing without them drops them. */
  items?: ExpenseItem[];
  /** Where it was. Null only in a command, to remove it. */
  place?: string | null;
  /** The app suggested the name. */
  nameAuto?: boolean;
  /** Only whoever paid or recorded it receives it; without it, it stays. */
  bank?: BankNote | null;
  /** When it was entered in the app. */
  createdAt?: string;
  /** In Personal, where the balances of a shared expense are kept. */
  ledgerId?: string;
  /** Who pays the part of somebody else. */
  covers?: Cover[];
  /** Whose part was already paid; missing where everything is netted. */
  settled?: string[];
  /** It came from another space; its name, only for whoever belongs there. */
  moved?: { by: string; mine: boolean; on: string; from: string | null };
};
type ExpenseFields = Pick<
  ExpenseRecord,
  | "payerId"
  | "description"
  | "spentOn"
  | "amountMinor"
  | "currency"
  | "splits"
  | "items"
  | "place"
  | "nameAuto"
  | "bank"
  | "payers"
>;
/** Where an expense of one's own is kept once other people share it. */
export type ShareTo =
  { place: "personal" | "add" } | { place: "new"; name: string };
export type ExpenseCommand =
  | ({ operation: "create" } & ExpenseFields)
  | ({
      operation: "update";
      id: string;
      expectedVersion: number;
      /** Then the other people are identified by their account. */
      to?: ShareTo;
    } & ExpenseFields)
  | { operation: "void"; id: string; expectedVersion: number };
/** Compatible con un pool PostgreSQL. El BFF usa un login dedicado miembro de cusco_bff.
 * El adaptador no abre conexiones ni usa claves de servicio de Supabase.
 */
export interface SqlExecutor {
  query(
    text: string,
    values: readonly unknown[],
  ): Promise<{ rows: { result: unknown }[] }>;
}
type PersistenceCode =
  | "INVALID_INPUT"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "CONFLICT"
  | "UNAVAILABLE"
  | "RATE_LIMITED"
  | "DAILY_LIMIT"
  | "STALE_VERSION"
  | "PERSON_FORBIDDEN";
export class PersistenceError extends Error {
  readonly code: PersistenceCode;
  constructor(code: PersistenceCode) {
    super(
      {
        INVALID_INPUT: "Revisa los datos de la operación.",
        UNAUTHORIZED: "El enlace o la sesión ya no es válido.",
        FORBIDDEN: "No puedes realizar esta acción.",
        CONFLICT:
          "Los datos cambiaron o la operación entra en conflicto. Recarga antes de continuar.",
        UNAVAILABLE: "No se pudo completar la operación.",
        RATE_LIMITED: "Demasiadas solicitudes. Inténtalo en un minuto.",
        DAILY_LIMIT:
          "Llegaste al máximo de registros por día en este espacio. No cierres esta ventana y vuelve a guardar más tarde.",
        STALE_VERSION:
          "Los datos cambiaron. Actualiza el libro y revisa la operación.",
        PERSON_FORBIDDEN:
          "Solo puedes agregar a tus contactos. Revisa las personas del reparto.",
      }[code],
    );
    this.name = "PersistenceError";
    this.code = code;
  }
}
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value === value.trim() &&
    uuidPattern.test(value)
  );
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function minor(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value === value.trim() &&
    /^[1-9][0-9]{0,13}$/.test(value)
  );
}
function version(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= 2147483647
  );
}
function realDate(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value < "2000-01-01" ||
    value > "2100-12-31"
  )
    return false;
  const date = new Date(value + "T00:00:00Z");
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}
/** One amount per person, adding up to the total. */
function addUp(parts: unknown[], amountMinor: string): boolean {
  const ids = new Set<string>();
  let total = 0n;
  for (const part of parts) {
    if (
      !object(part) ||
      Object.keys(part).some(
        (k) => !["participantId", "amountMinor"].includes(k),
      ) ||
      !isUuid(part.participantId) ||
      !minor(part.amountMinor)
    )
      return false;
    const id = part.participantId.toLowerCase();
    if (ids.has(id)) return false;
    ids.add(id);
    total += BigInt(part.amountMinor);
  }
  return total === BigInt(amountMinor);
}
function validFields(value: Record<string, unknown>): boolean {
  if (
    !isUuid(value.payerId) ||
    typeof value.description !== "string" ||
    !value.description.trim() ||
    value.description.length > 240 ||
    !realDate(value.spentOn) ||
    !minor(value.amountMinor) ||
    !["PEN", "USD"].includes(value.currency as string) ||
    !Array.isArray(value.splits) ||
    !value.splits.length ||
    value.splits.length > 200
  )
    return false;
  const { payers } = value;
  return (
    addUp(value.splits, value.amountMinor) &&
    (payers === undefined ||
      payers === null ||
      (Array.isArray(payers) &&
        payers.length > 1 &&
        payers.length <= PAYER_LIMIT &&
        addUp(payers, value.amountMinor) &&
        payers.some((one) => one.participantId === value.payerId))) &&
    (value.place === undefined ||
      value.place === null ||
      validPlace(value.place)) &&
    ["undefined", "boolean"].includes(typeof value.nameAuto) &&
    (value.bank === undefined ||
      value.bank === null ||
      validBank(value.bank)) &&
    (value.items === undefined ||
      validItems(
        value.items,
        value.amountMinor,
        value.splits as ExpenseSplitRecord[],
      ))
  );
}
function validTo(value: unknown): value is ShareTo {
  if (!object(value)) return false;
  const { place, name, ...rest } = value;
  if (Object.keys(rest).length) return false;
  return place === "new"
    ? typeof name === "string" && !!name.trim() && name.trim().length <= 80
    : (place === "personal" || place === "add") && name === undefined;
}
export function validateExpenseCommand(
  value: unknown,
): asserts value is ExpenseCommand {
  if (
    !object(value) ||
    !["create", "update", "void"].includes(value.operation as string)
  )
    throw new PersistenceError("INVALID_INPUT");
  const fields = [
    "payerId",
    "description",
    "spentOn",
    "amountMinor",
    "currency",
    "splits",
    "items",
    "place",
    "nameAuto",
    "bank",
    "payers",
  ];
  const allowed =
    value.operation === "create"
      ? ["operation", ...fields]
      : value.operation === "update"
        ? ["operation", "id", "expectedVersion", "to", ...fields]
        : ["operation", "id", "expectedVersion"];
  if (
    Object.keys(value).some((k) => !allowed.includes(k)) ||
    (value.operation !== "create" &&
      (!isUuid(value.id) || !version(value.expectedVersion))) ||
    (value.to !== undefined && !validTo(value.to)) ||
    (value.operation !== "void" && !validFields(value))
  )
    throw new PersistenceError("INVALID_INPUT");
}
function sessionHash(token: string) {
  if (
    !/^[A-Za-z0-9_-]{43}$/.test(token) ||
    Buffer.from(token, "base64url").length !== 32 ||
    Buffer.from(token, "base64url").toString("base64url") !== token
  )
    throw new PersistenceError("UNAUTHORIZED");
  return createHash("sha256").update(token, "utf8").digest("hex");
}
function record(value: unknown): ExpenseRecord {
  if (
    !object(value) ||
    !isUuid(value.id) ||
    !version(value.version) ||
    !["active", "voided"].includes(value.state as string) ||
    !["manual", "bulk", "csv", "excel", "image"].includes(
      value.source as string,
    ) ||
    !validFields(value) ||
    (value.covers !== undefined &&
      (!Array.isArray(value.covers) ||
        value.covers.some(
          (cover) =>
            !object(cover) ||
            !isUuid(cover.participantId) ||
            !isUuid(cover.byId) ||
            typeof cover.gift !== "boolean",
        ))) ||
    (value.settled !== undefined &&
      (!Array.isArray(value.settled) || !value.settled.every(isUuid))) ||
    (value.moved !== undefined &&
      (!object(value.moved) ||
        typeof value.moved.by !== "string" ||
        !realDate(value.moved.on) ||
        !(value.moved.from === null || typeof value.moved.from === "string")))
  )
    throw new PersistenceError("UNAVAILABLE");
  // Contrato JSON: importes como strings; jamás convertir bigint a Number.
  const clean = value as ExpenseRecord;
  return {
    id: clean.id,
    payerId: clean.payerId,
    description: clean.description,
    spentOn: clean.spentOn,
    amountMinor: clean.amountMinor,
    currency: clean.currency,
    source: clean.source,
    state: clean.state,
    version: clean.version,
    splits: clean.splits.map((s) => ({
      participantId: s.participantId,
      amountMinor: s.amountMinor,
    })),
    ...(clean.payers ? { payers: clean.payers } : {}),
    ...(clean.items ? { items: clean.items } : {}),
    ...(clean.place ? { place: clean.place } : {}),
    ...(clean.nameAuto ? { nameAuto: true } : {}),
    ...(clean.bank ? { bank: clean.bank } : {}),
    ...(typeof clean.createdAt === "string" &&
    Number.isFinite(Date.parse(clean.createdAt))
      ? { createdAt: clean.createdAt }
      : {}),
    ...(isUuid(clean.ledgerId) ? { ledgerId: clean.ledgerId } : {}),
    ...(clean.covers
      ? {
          covers: clean.covers.map(({ participantId, byId, gift }) => ({
            participantId,
            byId,
            gift,
          })),
        }
      : {}),
    ...(clean.settled ? { settled: clean.settled } : {}),
    ...(clean.moved
      ? {
          moved: {
            by: clean.moved.by,
            mine: clean.moved.mine === true,
            on: clean.moved.on,
            from: clean.moved.from,
          },
        }
      : {}),
  };
}
function safeFailure(error: unknown): never {
  if (error instanceof PersistenceError) throw error;
  const code =
    object(error) && typeof error.code === "string" ? error.code : "";
  if (code === "28000") throw new PersistenceError("UNAUTHORIZED");
  if (code === "42501")
    throw new PersistenceError(
      object(error) && error.message === "person_forbidden"
        ? "PERSON_FORBIDDEN"
        : "FORBIDDEN",
    );
  if (
    code === "40001" &&
    object(error) &&
    error.message === "expense_version_conflict"
  )
    throw new PersistenceError("STALE_VERSION");
  // 55000: while an invitation is open the expense does not change.
  if (["23505", "40001", "40P01", "55000"].includes(code))
    throw new PersistenceError("CONFLICT");
  if (
    [
      "22023",
      "22P02",
      "22007",
      "22008",
      "23514",
      "23502",
      "23503",
      "22003",
    ].includes(code)
  )
    throw new PersistenceError("INVALID_INPUT");
  // No conservar cause, SQL, payload, detail ni mensaje del driver.
  throw new PersistenceError("UNAVAILABLE");
}
export class ExpenseRepository {
  private readonly database: SqlExecutor;
  constructor(database: SqlExecutor) {
    this.database = database;
  }
  async mutate(
    sessionToken: string,
    key: string,
    command: ExpenseCommand,
  ): Promise<{ expense: ExpenseRecord; spaceId?: string }> {
    try {
      const hash = sessionHash(sessionToken);
      if (!isUuid(key)) throw new PersistenceError("INVALID_INPUT");
      validateExpenseCommand(command);
      const shared = command.operation === "update" && !!command.to;
      const { rows } = await this.database.query(
        `select app_api.${shared ? "expense_share" : "mutate_expense"}($1::text,$2::uuid,$3::jsonb) as result`,
        [hash, key, JSON.stringify(command)],
      );
      const result = rows[0]?.result;
      if (!shared) return { expense: record(result) };
      if (!object(result) || !isUuid(result.spaceId))
        throw new PersistenceError("UNAVAILABLE");
      return { expense: record(result.expense), spaceId: result.spaceId };
    } catch (error) {
      return safeFailure(error);
    }
  }
  async list(sessionToken: string): Promise<ExpenseRecord[]> {
    try {
      const result = await this.database.query(
        "select app_api.list_expenses($1::text) as result",
        [sessionHash(sessionToken)],
      );
      const values = result.rows[0]?.result;
      if (!Array.isArray(values)) throw new PersistenceError("UNAVAILABLE");
      return values.map(record);
    } catch (error) {
      return safeFailure(error);
    }
  }
}

export { record as parseExpenseRecord };
