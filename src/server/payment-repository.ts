import {
  PersistenceError,
  parseExpenseRecord,
  type ExpenseRecord,
  type SqlExecutor,
} from "./expense-repository.ts";
import { hashToken } from "./tokens.ts";
import {
  paymentBalances,
  PaymentError,
  type Payment,
  type PaymentActor,
  type PaymentLedger,
} from "../domain/payments.ts";
export type PaymentAllocation = { expenseId: string; amountMinor: string };
export type PaymentPosition = {
  expenseId: string;
  senderId: string;
  receiverId: string;
  currency: "PEN" | "USD";
  amountMinor: string;
  confirmedMinor: string;
  pendingMinor: string;
  remainingMinor: string;
  description: string;
  spentOn: string;
};
export type SettlementReconciliation = {
  senderId: string;
  receiverId: string;
  currency: "PEN" | "USD";
  amountMinor: string;
};
export type PaymentRecord = Omit<Payment, "amountMinor"> & {
  amountMinor: string;
  expenseAllocations?: PaymentAllocation[];
  bilateralEventId?: string | null;
  paidOn?: string;
  createdAt?: string;
};
export type BilateralAllocation = {
  expenseId: string;
  senderId: string;
  receiverId: string;
  amountMinor: string;
};
export type BilateralSettlementEvent = {
  id: string;
  participantId: string;
  counterpartyId: string;
  currency: "PEN" | "USD";
  kind: "net" | "expense";
  expenseId: string | null;
  paymentId: string | null;
  state: "confirmed" | "rejected";
  version: number;
  paidOn: string;
  createdAt: string;
  senderId: string | null;
  receiverId: string | null;
  amountMinor: string;
  offsetMinor: string;
  allocations: BilateralAllocation[];
};
export type PaymentContext = {
  actor: {
    id: string;
    role: "participant" | "admin";
    participantId: string | null;
  };
  ledgerVersion: number;
  configuration:
    | { mode: "separate" }
    | {
        mode: "consolidated";
        rate: { numerator: string; denominator: string };
      };
  configurationChosenBy: string | null;
  participants: string[];
  expenses: ExpenseRecord[];
  payments: PaymentRecord[];
  positions?: PaymentPosition[];
  reconciliationRequired?: SettlementReconciliation[];
  bilateralEvents?: BilateralSettlementEvent[];
};
export type PaymentCommand =
  | {
      operation: "settle";
      participantId: string;
      counterpartyId: string;
      currency: "PEN" | "USD";
      kind: "net" | "expense";
      expenseId?: string;
      expectedLedgerVersion: number;
      paidOn?: string;
    }
  | {
      operation: "deny";
      id: string;
      expectedPaymentVersion: number;
      expectedLedgerVersion: number;
    }
  | {
      operation: "register";
      senderId: string;
      receiverId: string;
      amountMinor: string;
      currency: "PEN" | "USD";
      expectedLedgerVersion: number;
      expenseIds?: string[];
    }
  | {
      operation: "receive";
      senderId: string;
      receiverId: string;
      amountMinor: string;
      currency: "PEN" | "USD";
      expenseIds: string[];
      expectedLedgerVersion: number;
    }
  | {
      operation: "confirm";
      id: string;
      expectedPaymentVersion: number;
      expectedLedgerVersion: number;
      reviewedLedgerVersion: number;
    }
  | {
      operation: "reject";
      id: string;
      expectedPaymentVersion: number;
      expectedLedgerVersion: number;
    }
  | {
      operation: "void";
      id: string;
      expectedPaymentVersion: number;
      expectedLedgerVersion: number;
      reason: string;
    }
  | { operation: "configure"; mode: "separate"; expectedLedgerVersion: number }
  | {
      operation: "configure";
      mode: "consolidated";
      rateNumerator: string;
      rateDenominator: string;
      expectedLedgerVersion: number;
    };
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const uuid = (v: unknown): v is string =>
  typeof v === "string" &&
  v.length === 36 &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const integer = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const positive = (v: unknown, digits = 14): v is string =>
  typeof v === "string" &&
  v.length <= digits &&
  v === v.trim() &&
  /^[1-9][0-9]*$/.test(v);
const realDate = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  v >= "2000-01-01" &&
  v <= "2100-12-31" &&
  Number.isFinite(Date.parse(v + "T00:00:00Z")) &&
  new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;
const timestamp = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(
    v,
  ) &&
  Number.isFinite(Date.parse(v));
function invalid(): never {
  throw new PersistenceError("INVALID_INPUT");
}
export function validatePaymentCommand(
  v: unknown,
): asserts v is PaymentCommand {
  if (!object(v) || !integer(v.expectedLedgerVersion)) invalid();
  let allowed: string[];
  if (v.operation === "settle") {
    allowed = [
      "operation",
      "participantId",
      "counterpartyId",
      "currency",
      "kind",
      "expectedLedgerVersion",
      "paidOn",
    ];
    if (
      !uuid(v.participantId) ||
      !uuid(v.counterpartyId) ||
      v.participantId.toLowerCase() === v.counterpartyId.toLowerCase() ||
      !["PEN", "USD"].includes(String(v.currency)) ||
      !["net", "expense"].includes(String(v.kind)) ||
      (v.paidOn !== undefined && !realDate(v.paidOn))
    )
      invalid();
    if (v.kind === "expense") {
      allowed.push("expenseId");
      if (!uuid(v.expenseId)) invalid();
    } else if (v.expenseId !== undefined) invalid();
  } else if (v.operation === "deny") {
    allowed = [
      "operation",
      "id",
      "expectedPaymentVersion",
      "expectedLedgerVersion",
    ];
    if (
      !uuid(v.id) ||
      !integer(v.expectedPaymentVersion) ||
      v.expectedPaymentVersion < 1
    )
      invalid();
  } else if (v.operation === "register" || v.operation === "receive") {
    allowed = [
      "operation",
      "senderId",
      "receiverId",
      "amountMinor",
      "currency",
      "expectedLedgerVersion",
    ];
    if (v.operation === "receive" && v.expenseIds === undefined) invalid();
    if (v.expenseIds !== undefined) {
      allowed.push("expenseIds");
      if (
        !Array.isArray(v.expenseIds) ||
        v.expenseIds.length < 1 ||
        v.expenseIds.length > 200 ||
        v.expenseIds.some((id) => !uuid(id)) ||
        new Set(v.expenseIds.map((id) => String(id).toLowerCase())).size !==
          v.expenseIds.length
      )
        invalid();
    }
    if (
      !uuid(v.senderId) ||
      !uuid(v.receiverId) ||
      v.senderId === v.receiverId ||
      !positive(v.amountMinor) ||
      !["PEN", "USD"].includes(v.currency as string)
    )
      invalid();
  } else if (v.operation === "configure") {
    allowed = ["operation", "mode", "expectedLedgerVersion"];
    if (v.mode === "consolidated") {
      allowed.push("rateNumerator", "rateDenominator");
      if (!positive(v.rateNumerator, 18) || !positive(v.rateDenominator, 18))
        invalid();
    } else if (v.mode !== "separate") invalid();
  } else if (["confirm", "reject", "void"].includes(v.operation as string)) {
    allowed = [
      "operation",
      "id",
      "expectedPaymentVersion",
      "expectedLedgerVersion",
    ];
    if (
      !uuid(v.id) ||
      !integer(v.expectedPaymentVersion) ||
      v.expectedPaymentVersion === 0
    )
      invalid();
    if (v.operation === "confirm") {
      allowed.push("reviewedLedgerVersion");
      if (
        !integer(v.reviewedLedgerVersion) ||
        v.reviewedLedgerVersion !== v.expectedLedgerVersion
      )
        invalid();
    }
    if (v.operation === "void") {
      allowed.push("reason");
      if (
        typeof v.reason !== "string" ||
        !v.reason.trim() ||
        v.reason.length > 500
      )
        invalid();
    }
  } else invalid();
  if (Object.keys(v).some((k) => !allowed.includes(k))) invalid();
}
export function paymentLedger(context: PaymentContext): PaymentLedger {
  const actorConfig = context.configuration;
  return {
    hasConfirmedOffsets: (context.bilateralEvents ?? []).some(
      (event) => event.state === "confirmed" && BigInt(event.offsetMinor) > 0n,
    ),
    version: context.ledgerVersion,
    configuration:
      actorConfig.mode === "separate"
        ? { mode: "separate" }
        : {
            mode: "consolidated",
            rate: {
              numerator: BigInt(actorConfig.rate.numerator),
              denominator: BigInt(actorConfig.rate.denominator),
            },
          },
    configurationChosenBy: context.configurationChosenBy,
    participants: context.participants,
    expenses: context.expenses.map((e) => ({
      payerId: e.payerId,
      currency: e.currency,
      amountMinor: BigInt(e.amountMinor),
      splits: e.splits.map((s) => ({
        participantId: s.participantId,
        amountMinor: BigInt(s.amountMinor),
      })),
    })),
    payments: context.payments.map((p) => ({
      ...p,
      amountMinor: BigInt(p.amountMinor),
      voidReason:
        p.state === "voided"
          ? (p.voidReason ?? "[motivo reservado]")
          : p.voidReason,
    })),
    audit: [],
  };
}
export function paymentActor(context: PaymentContext): PaymentActor {
  return context.actor.role === "admin"
    ? { id: context.actor.id, role: "admin" }
    : {
        id: context.actor.id,
        role: "participant",
        participantId: context.actor.participantId!,
      };
}
export function parsePaymentContext(value: unknown): PaymentContext {
  if (
    !object(value) ||
    !integer(value.ledgerVersion) ||
    !object(value.actor) ||
    !uuid(value.actor.id) ||
    !["participant", "admin"].includes(value.actor.role as string) ||
    (value.actor.role === "admin"
      ? value.actor.participantId !== null
      : !uuid(value.actor.participantId)) ||
    (value.configurationChosenBy !== null &&
      !uuid(value.configurationChosenBy)) ||
    !Array.isArray(value.participants) ||
    value.participants.some((id) => !uuid(id)) ||
    new Set(value.participants).size !== value.participants.length ||
    !Array.isArray(value.expenses) ||
    !Array.isArray(value.payments) ||
    !object(value.configuration)
  )
    throw new PersistenceError("UNAVAILABLE");
  const c = value.configuration;
  if (
    c.mode !== "separate" &&
    (c.mode !== "consolidated" ||
      !object(c.rate) ||
      !positive(c.rate.numerator, 18) ||
      !positive(c.rate.denominator, 18))
  )
    throw new PersistenceError("UNAVAILABLE");
  if (
    value.actor.role === "participant" &&
    !value.participants.includes(value.actor.participantId)
  )
    throw new PersistenceError("UNAVAILABLE");
  const payments = value.payments.map((v) => {
    if (
      !object(v) ||
      !uuid(v.id) ||
      !uuid(v.senderId) ||
      !uuid(v.receiverId) ||
      !positive(v.amountMinor) ||
      !["PEN", "USD"].includes(v.currency as string) ||
      !integer(v.version) ||
      v.version === 0 ||
      !uuid(v.createdBy) ||
      (v.bilateralEventId !== undefined &&
        v.bilateralEventId !== null &&
        !uuid(v.bilateralEventId)) ||
      (v.paidOn !== undefined && !realDate(v.paidOn)) ||
      (v.createdAt !== undefined && !timestamp(v.createdAt)) ||
      [v.confirmedBy, v.rejectedBy, v.voidedBy].some(
        (id) => id !== null && !uuid(id),
      ) ||
      (v.voidReason !== null &&
        (typeof v.voidReason !== "string" ||
          !v.voidReason.trim() ||
          v.voidReason.length > 500))
    )
      throw new PersistenceError("UNAVAILABLE");
    if (
      value.actor &&
      (value.actor as Record<string, unknown>).role !== "admin" &&
      v.voidReason !== null
    )
      throw new PersistenceError("UNAVAILABLE");
    let expenseAllocations: PaymentAllocation[] | undefined;
    if (v.expenseAllocations !== undefined) {
      if (
        !Array.isArray(v.expenseAllocations) ||
        v.expenseAllocations.length > 200 ||
        v.expenseAllocations.some(
          (part) =>
            !object(part) ||
            !uuid(part.expenseId) ||
            !positive(part.amountMinor),
        )
      )
        throw new PersistenceError("UNAVAILABLE");
      expenseAllocations = v.expenseAllocations as PaymentAllocation[];
      if (
        new Set(expenseAllocations.map((part) => part.expenseId)).size !==
          expenseAllocations.length ||
        expenseAllocations.reduce(
          (sum, part) => sum + BigInt(part.amountMinor),
          0n,
        ) > BigInt(v.amountMinor)
      )
        throw new PersistenceError("UNAVAILABLE");
    }
    return {
      ...(expenseAllocations === undefined ? {} : { expenseAllocations }),
      ...(v.bilateralEventId === undefined
        ? {}
        : { bilateralEventId: v.bilateralEventId }),
      ...(v.paidOn === undefined ? {} : { paidOn: v.paidOn }),
      ...(v.createdAt === undefined ? {} : { createdAt: v.createdAt }),
      id: v.id,
      senderId: v.senderId,
      receiverId: v.receiverId,
      amountMinor: v.amountMinor,
      currency: v.currency,
      state: v.state,
      version: v.version,
      createdBy: v.createdBy,
      confirmedBy: v.confirmedBy,
      rejectedBy: v.rejectedBy,
      voidedBy: v.voidedBy,
      voidReason: v.voidReason,
    } as PaymentRecord;
  });
  const context: PaymentContext = {
    actor: {
      id: value.actor.id,
      role: value.actor.role as PaymentContext["actor"]["role"],
      participantId: value.actor.participantId as string | null,
    },
    ledgerVersion: value.ledgerVersion,
    configuration:
      c.mode === "separate"
        ? { mode: "separate" }
        : {
            mode: "consolidated",
            rate: {
              numerator: (c.rate as Record<string, string>).numerator,
              denominator: (c.rate as Record<string, string>).denominator,
            },
          },
    configurationChosenBy: value.configurationChosenBy as string | null,
    participants: value.participants as string[],
    expenses: value.expenses.map(parseExpenseRecord),
    payments,
  };
  const nonnegative = (v: unknown): v is string =>
    typeof v === "string" && /^(0|[1-9][0-9]{0,35})$/.test(v);
  if (value.positions !== undefined) {
    if (
      !Array.isArray(value.positions) ||
      value.positions.some(
        (part) =>
          !object(part) ||
          !uuid(part.expenseId) ||
          !uuid(part.senderId) ||
          !uuid(part.receiverId) ||
          part.senderId === part.receiverId ||
          !["PEN", "USD"].includes(String(part.currency)) ||
          !positive(part.amountMinor, 36) ||
          !nonnegative(part.confirmedMinor) ||
          !nonnegative(part.pendingMinor) ||
          !nonnegative(part.remainingMinor) ||
          typeof part.description !== "string" ||
          part.description.length > 240 ||
          typeof part.spentOn !== "string" ||
          !/^\d{4}-\d{2}-\d{2}$/.test(part.spentOn),
      )
    )
      throw new PersistenceError("UNAVAILABLE");
    context.positions = value.positions as PaymentPosition[];
    const seen = new Set<string>();
    for (const part of context.positions) {
      const key = `${part.expenseId}:${part.senderId}`;
      const expected =
        BigInt(part.amountMinor) > BigInt(part.confirmedMinor)
          ? BigInt(part.amountMinor) - BigInt(part.confirmedMinor)
          : 0n;
      if (
        seen.has(key) ||
        !context.participants.includes(part.senderId) ||
        !context.participants.includes(part.receiverId) ||
        !context.expenses.some((expense) => expense.id === part.expenseId) ||
        BigInt(part.remainingMinor) !== expected
      )
        throw new PersistenceError("UNAVAILABLE");
      seen.add(key);
    }
  }
  if (value.reconciliationRequired !== undefined) {
    if (
      !Array.isArray(value.reconciliationRequired) ||
      value.reconciliationRequired.some(
        (part) =>
          !object(part) ||
          !uuid(part.senderId) ||
          !uuid(part.receiverId) ||
          part.senderId === part.receiverId ||
          !["PEN", "USD"].includes(String(part.currency)) ||
          !positive(part.amountMinor, 36) ||
          !context.participants.includes(part.senderId as string) ||
          !context.participants.includes(part.receiverId as string),
      )
    )
      throw new PersistenceError("UNAVAILABLE");
    context.reconciliationRequired =
      value.reconciliationRequired as SettlementReconciliation[];
  }
  if (value.bilateralEvents !== undefined) {
    if (
      !Array.isArray(value.bilateralEvents) ||
      value.bilateralEvents.length > 20000
    )
      throw new PersistenceError("UNAVAILABLE");
    const seen = new Set<string>();
    context.bilateralEvents = value.bilateralEvents.map((v) => {
      if (
        !object(v) ||
        !uuid(v.id) ||
        seen.has(v.id) ||
        !uuid(v.participantId) ||
        !uuid(v.counterpartyId) ||
        v.participantId === v.counterpartyId ||
        !context.participants.includes(v.participantId) ||
        !context.participants.includes(v.counterpartyId) ||
        !["PEN", "USD"].includes(String(v.currency)) ||
        !["net", "expense"].includes(String(v.kind)) ||
        !["confirmed", "rejected"].includes(String(v.state)) ||
        !integer(v.version) ||
        v.version < 1 ||
        !realDate(v.paidOn) ||
        !timestamp(v.createdAt) ||
        !nonnegative(v.amountMinor) ||
        !nonnegative(v.offsetMinor) ||
        !Array.isArray(v.allocations) ||
        v.allocations.length < 1 ||
        v.allocations.length > 10000 ||
        (v.paymentId !== null && !uuid(v.paymentId)) ||
        (v.kind === "expense" ? !uuid(v.expenseId) : v.expenseId !== null)
      )
        throw new PersistenceError("UNAVAILABLE");
      seen.add(v.id);
      let outgoing = 0n,
        incoming = 0n;
      const allocationIds = new Set<string>();
      for (const a of v.allocations) {
        if (
          !object(a) ||
          !uuid(a.expenseId) ||
          !uuid(a.senderId) ||
          !uuid(a.receiverId) ||
          !positive(a.amountMinor, 36) ||
          !(
            (a.senderId === v.participantId &&
              a.receiverId === v.counterpartyId) ||
            (a.senderId === v.counterpartyId &&
              a.receiverId === v.participantId)
          ) ||
          (v.kind === "expense" && a.expenseId !== v.expenseId)
        )
          throw new PersistenceError("UNAVAILABLE");
        const key = `${a.expenseId}:${a.senderId}`;
        if (allocationIds.has(key)) throw new PersistenceError("UNAVAILABLE");
        allocationIds.add(key);
        if (a.senderId === v.participantId) outgoing += BigInt(a.amountMinor);
        else incoming += BigInt(a.amountMinor);
      }
      const cash = BigInt(v.amountMinor),
        offset = BigInt(v.offsetMinor),
        net = outgoing - incoming;
      if (
        (v.kind === "expense" &&
          (offset !== 0n || v.allocations.length !== 1)) ||
        cash !== (net < 0n ? -net : net) ||
        offset !== (outgoing < incoming ? outgoing : incoming) ||
        (cash === 0n
          ? v.kind !== "net" ||
            offset === 0n ||
            v.senderId !== null ||
            v.receiverId !== null ||
            v.paymentId !== null
          : !uuid(v.paymentId) ||
            v.senderId !== (net > 0n ? v.participantId : v.counterpartyId) ||
            v.receiverId !== (net > 0n ? v.counterpartyId : v.participantId))
      )
        throw new PersistenceError("UNAVAILABLE");
      return v as unknown as BilateralSettlementEvent;
    });
  }
  if (context.bilateralEvents !== undefined) {
    const linkedPayments = new Set<string>();
    for (const event of context.bilateralEvents) {
      if (event.paymentId === null) {
        if (context.payments.some((p) => p.bilateralEventId === event.id))
          throw new PersistenceError("UNAVAILABLE");
        continue;
      }
      const cash = context.payments.find((p) => p.id === event.paymentId);
      if (
        !cash ||
        linkedPayments.has(event.paymentId) ||
        cash.bilateralEventId !== event.id ||
        cash.senderId !== event.senderId ||
        cash.receiverId !== event.receiverId ||
        cash.currency !== event.currency ||
        cash.amountMinor !== event.amountMinor ||
        cash.state !== event.state ||
        (cash.paidOn !== undefined && cash.paidOn !== event.paidOn)
      )
        throw new PersistenceError("UNAVAILABLE");
      linkedPayments.add(event.paymentId);
    }
    if (
      context.payments.some(
        (p) =>
          p.bilateralEventId &&
          !context.bilateralEvents!.some(
            (e) => e.id === p.bilateralEventId && e.paymentId === p.id,
          ),
      )
    )
      throw new PersistenceError("UNAVAILABLE");
  }
  if (context.expenses.some((e) => e.state !== "active"))
    throw new PersistenceError("UNAVAILABLE");
  try {
    paymentBalances(paymentLedger(context));
  } catch {
    throw new PersistenceError("UNAVAILABLE");
  }
  return context;
}
function failure(e: unknown): never {
  if (e instanceof PersistenceError || e instanceof PaymentError) throw e;
  const code = object(e) ? e.code : null;
  if (code === "28000") throw new PersistenceError("UNAUTHORIZED");
  if (code === "42501") throw new PersistenceError("FORBIDDEN");
  if (
    code === "40001" &&
    object(e) &&
    [
      "ledger_version_conflict",
      "payment_version_conflict",
      "payment_review_conflict",
      "payment_positions_conflict",
      "bilateral_version_conflict",
      "bilateral_positions_conflict",
      "bilateral_payment_version_conflict",
    ].includes(e.message as string)
  )
    throw new PersistenceError("STALE_VERSION");
  if (["23505", "40001", "40P01"].includes(code as string))
    throw new PersistenceError("CONFLICT");
  if (code === "55000" && object(e) && e.message === "bilateral_event_required")
    throw new PersistenceError("CONFLICT");
  if (code === "55000")
    throw new PaymentError(
      object(e) && e.message === "configuration_required"
        ? "CONFIGURATION_REQUIRED"
        : "CONFIGURATION_LOCKED",
    );
  if (
    [
      "22023",
      "22P02",
      "22003",
      "22007",
      "22008",
      "23514",
      "23502",
      "23503",
    ].includes(code as string)
  )
    throw new PersistenceError("INVALID_INPUT");
  throw new PersistenceError("UNAVAILABLE");
}
export class PaymentRepository {
  private database: SqlExecutor;
  constructor(database: SqlExecutor) {
    this.database = database;
  }
  async context(token: string): Promise<PaymentContext> {
    try {
      const result = await this.database.query(
        "select app_api.payment_context($1::text) as result",
        [hashToken(token)],
      );
      return parsePaymentContext(result.rows[0]?.result);
    } catch (e) {
      return failure(e);
    }
  }
  async mutate(
    token: string,
    key: string,
    command: PaymentCommand,
  ): Promise<PaymentContext> {
    try {
      const hash = hashToken(token);
      if (!uuid(key)) invalid();
      validatePaymentCommand(command);
      const result = await this.database.query(
        command.operation === "settle" || command.operation === "deny"
          ? "select app_api.mutate_bilateral_payment($1::text,$2::uuid,$3::jsonb) as result"
          : "select app_api.mutate_payment($1::text,$2::uuid,$3::jsonb) as result",
        [hash, key, JSON.stringify(command)],
      );
      return parsePaymentContext(result.rows[0]?.result);
    } catch (e) {
      return failure(e);
    }
  }
}
