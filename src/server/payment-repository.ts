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
  /** Parts of other people that the sender pays, already in the amount. */
  covers?: { participantId: string; amountMinor: string }[];
  /** Whom the receiver pays this part for the sender. */
  paidToId?: string;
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
  groupEventId?: string | null;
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
export type GroupCredit = {
  eventId: string;
  senderId: string;
  receiverId: string;
  currency: "PEN" | "USD";
  amountMinor: string;
};
export type GroupApplication = GroupCredit & { expenseId: string };
export type GroupSettlementEvent = {
  id: string;
  paymentId: string | null;
  kind: "payment" | "consolidation" | "pair";
  senderId: string | null;
  receiverId: string | null;
  currency: "PEN" | "USD";
  amountMinor: string;
  state: "confirmed" | "rejected";
  version: number;
  paidOn: string;
  createdAt: string;
  actorParticipantId: string | null;
  involvedParticipants: string[];
  allocations: GroupApplication[];
  sources: {
    expenseId: string;
    version: number;
    description: string;
    spentOn: string;
  }[];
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
  groupEvents?: GroupSettlementEvent[];
  groupCredits?: GroupCredit[];
  crossSpaceMovements?: {
    receiptId: string;
    appliedOn: string;
    senderId: string;
    receiverId: string;
    currency: "PEN" | "USD";
    amountMinor: string;
    createdAt?: string;
  }[];
  groupApplications?: GroupApplication[];
  groupCycles?: { currency: "PEN" | "USD"; participantIds: string[] }[];
};
export type PaymentCommand =
  | {
      operation: "group-settle";
      senderId: string;
      receiverId: string;
      currency: "PEN" | "USD";
      amountMinor: string;
      expectedLedgerVersion: number;
      paidOn?: string;
    }
  | {
      operation: "group-consolidate";
      currency: "PEN" | "USD";
      expectedLedgerVersion: number;
    }
  | {
      operation: "group-deny";
      id: string;
      expectedPaymentVersion: number;
      expectedLedgerVersion: number;
    }
  | {
      operation: "settle";
      participantId: string;
      counterpartyId: string;
      currency: "PEN" | "USD";
      kind: "net" | "expense";
      expenseId?: string;
      expectedLedgerVersion: number;
      paidOn?: string;
      expectedAmountMinor?: string;
      /** The money that changed hands, when it is not the whole balance. */
      amountMinor?: string;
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
  if (v.operation === "group-settle") {
    allowed = [
      "operation",
      "senderId",
      "receiverId",
      "currency",
      "amountMinor",
      "expectedLedgerVersion",
      "paidOn",
    ];
    if (
      !uuid(v.senderId) ||
      !uuid(v.receiverId) ||
      v.senderId.toLowerCase() === v.receiverId.toLowerCase() ||
      !positive(v.amountMinor) ||
      !["PEN", "USD"].includes(String(v.currency)) ||
      (v.paidOn !== undefined && !realDate(v.paidOn))
    )
      invalid();
  } else if (v.operation === "group-consolidate") {
    allowed = ["operation", "currency", "expectedLedgerVersion"];
    if (!["PEN", "USD"].includes(String(v.currency))) invalid();
  } else if (v.operation === "group-deny") {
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
  } else if (v.operation === "settle") {
    allowed = [
      "operation",
      "participantId",
      "counterpartyId",
      "currency",
      "kind",
      "expectedLedgerVersion",
      "paidOn",
      "expectedAmountMinor",
      "amountMinor",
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
      if (!uuid(v.expenseId) || v.expectedAmountMinor !== undefined) invalid();
    } else if (v.expenseId !== undefined) invalid();
    if (
      v.expectedAmountMinor !== undefined &&
      (typeof v.expectedAmountMinor !== "string" ||
        !/^(0|[1-9][0-9]{0,13})$/.test(v.expectedAmountMinor))
    )
      invalid();
    if (
      v.amountMinor !== undefined &&
      (!positive(v.amountMinor) ||
        v.kind !== "net" ||
        v.expectedAmountMinor === undefined ||
        BigInt(v.amountMinor) > BigInt(v.expectedAmountMinor as string))
    )
      invalid();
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
    crossSpaceMovements: context.crossSpaceMovements?.map((movement) => ({
      ...movement,
      amountMinor: BigInt(movement.amountMinor),
    })),
    hasConfirmedOffsets:
      !!context.crossSpaceMovements?.length ||
      (context.groupEvents ?? []).some(
        (event) => event.state === "confirmed",
      ) ||
      (context.bilateralEvents ?? []).some(
        (event) =>
          event.state === "confirmed" && BigInt(event.offsetMinor) > 0n,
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
      payers: e.payers?.map((one) => ({
        participantId: one.participantId,
        amountMinor: BigInt(one.amountMinor),
      })),
      currency: e.currency,
      amountMinor: BigInt(e.amountMinor),
      splits: e.splits.map((s) => ({
        participantId: s.participantId,
        amountMinor: BigInt(s.amountMinor),
      })),
      covers: e.covers,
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
      (v.groupEventId !== undefined &&
        v.groupEventId !== null &&
        !uuid(v.groupEventId)) ||
      (!!v.groupEventId && !!v.bilateralEventId) ||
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
      ...(v.groupEventId === undefined ? {} : { groupEventId: v.groupEventId }),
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
          !/^\d{4}-\d{2}-\d{2}$/.test(part.spentOn) ||
          (part.paidToId !== undefined && !uuid(part.paidToId)) ||
          (part.covers !== undefined &&
            (!Array.isArray(part.covers) ||
              part.covers.some(
                (cover) =>
                  !object(cover) ||
                  !uuid(cover.participantId) ||
                  !positive(cover.amountMinor, 36),
              ))),
      )
    )
      throw new PersistenceError("UNAVAILABLE");
    context.positions = value.positions as PaymentPosition[];
    const seen = new Set<string>();
    for (const part of context.positions) {
      const key = `${part.expenseId}:${part.senderId}:${part.receiverId}`;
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
    // Excesses of confirmed payments carry a creditId: they are ordinary balances.
    context.reconciliationRequired = (
      value.reconciliationRequired as (SettlementReconciliation & {
        creditId?: unknown;
      })[]
    ).filter((part) => part.creditId === undefined);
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
  if (value.groupEvents !== undefined) {
    if (!Array.isArray(value.groupEvents) || value.groupEvents.length > 20000)
      throw new PersistenceError("UNAVAILABLE");
    const seen = new Set<string>();
    context.groupEvents = value.groupEvents.map((event) => {
      if (
        !object(event) ||
        !uuid(event.id) ||
        seen.has(event.id) ||
        !["payment", "consolidation", "pair"].includes(String(event.kind)) ||
        !["confirmed", "rejected"].includes(String(event.state)) ||
        !["PEN", "USD"].includes(String(event.currency)) ||
        !nonnegative(event.amountMinor) ||
        !integer(event.version) ||
        event.version < 1 ||
        !realDate(event.paidOn) ||
        !timestamp(event.createdAt) ||
        (event.actorParticipantId !== null &&
          (!uuid(event.actorParticipantId) ||
            !context.participants.includes(event.actorParticipantId))) ||
        !Array.isArray(event.involvedParticipants) ||
        !event.involvedParticipants.length ||
        event.involvedParticipants.some(
          (id) => !uuid(id) || !context.participants.includes(id),
        ) ||
        new Set(event.involvedParticipants).size !==
          event.involvedParticipants.length ||
        !Array.isArray(event.sources) ||
        event.sources.length > 20000 ||
        !Array.isArray(event.allocations) ||
        event.allocations.length > 140000
      )
        throw new PersistenceError("UNAVAILABLE");
      seen.add(event.id);
      if (BigInt(event.amountMinor) > 0n) {
        if (
          !uuid(event.paymentId) ||
          !uuid(event.senderId) ||
          !uuid(event.receiverId) ||
          event.senderId === event.receiverId ||
          !context.participants.includes(event.senderId) ||
          !context.participants.includes(event.receiverId) ||
          !event.involvedParticipants.includes(event.senderId) ||
          !event.involvedParticipants.includes(event.receiverId) ||
          event.kind === "consolidation"
        )
          throw new PersistenceError("UNAVAILABLE");
      } else if (
        event.kind === "payment" ||
        event.paymentId !== null ||
        event.senderId !== null ||
        event.receiverId !== null
      )
        throw new PersistenceError("UNAVAILABLE");
      const sources = new Set<string>();
      for (const source of event.sources) {
        if (
          !object(source) ||
          !uuid(source.expenseId) ||
          sources.has(source.expenseId) ||
          !integer(source.version) ||
          source.version < 1 ||
          typeof source.description !== "string" ||
          !source.description.trim() ||
          source.description.length > 240 ||
          !realDate(source.spentOn)
        )
          throw new PersistenceError("UNAVAILABLE");
        sources.add(source.expenseId);
      }
      const applications = new Set<string>();
      for (const part of event.allocations) {
        if (
          !object(part) ||
          part.eventId !== event.id ||
          !uuid(part.expenseId) ||
          !sources.has(part.expenseId) ||
          !uuid(part.senderId) ||
          !uuid(part.receiverId) ||
          part.senderId === part.receiverId ||
          !context.participants.includes(part.senderId) ||
          !context.participants.includes(part.receiverId) ||
          !event.involvedParticipants.includes(part.senderId) ||
          !event.involvedParticipants.includes(part.receiverId) ||
          part.currency !== event.currency ||
          !positive(part.amountMinor, 36)
        )
          throw new PersistenceError("UNAVAILABLE");
        const key = `${part.expenseId}:${part.senderId}:${part.receiverId}`;
        if (applications.has(key)) throw new PersistenceError("UNAVAILABLE");
        applications.add(key);
      }
      return event as unknown as GroupSettlementEvent;
    });
    for (const event of context.groupEvents) {
      const cash = context.payments.find((p) => p.id === event.paymentId);
      if (event.paymentId === null) {
        if (context.payments.some((p) => p.groupEventId === event.id))
          throw new PersistenceError("UNAVAILABLE");
      } else if (
        !cash ||
        cash.groupEventId !== event.id ||
        cash.senderId !== event.senderId ||
        cash.receiverId !== event.receiverId ||
        cash.amountMinor !== event.amountMinor ||
        cash.currency !== event.currency ||
        cash.state !== event.state ||
        (cash.paidOn !== undefined && cash.paidOn !== event.paidOn) ||
        (cash.expenseAllocations?.length ?? 0) !== 0
      )
        throw new PersistenceError("UNAVAILABLE");
    }
  }
  if (
    context.payments.some(
      (p) =>
        p.groupEventId &&
        !context.groupEvents?.some(
          (e) => e.id === p.groupEventId && e.paymentId === p.id,
        ),
    )
  )
    throw new PersistenceError("UNAVAILABLE");
  if (value.crossSpaceMovements !== undefined) {
    if (!Array.isArray(value.crossSpaceMovements))
      throw new PersistenceError("UNAVAILABLE");
    context.crossSpaceMovements = value.crossSpaceMovements.map((part) => {
      if (
        !object(part) ||
        !uuid(part.receiptId) ||
        !realDate(part.appliedOn) ||
        !uuid(part.senderId) ||
        !uuid(part.receiverId) ||
        part.senderId === part.receiverId ||
        !context.participants.includes(part.senderId) ||
        !context.participants.includes(part.receiverId) ||
        (part.currency !== "PEN" && part.currency !== "USD") ||
        !positive(part.amountMinor, 36) ||
        (part.createdAt !== undefined && !timestamp(part.createdAt))
      )
        throw new PersistenceError("UNAVAILABLE");
      return {
        receiptId: part.receiptId,
        ...(part.createdAt === undefined ? {} : { createdAt: part.createdAt }),
        appliedOn: part.appliedOn,
        senderId: part.senderId,
        receiverId: part.receiverId,
        currency: part.currency,
        amountMinor: part.amountMinor,
      };
    });
  }
  const excessCredits = (
    Array.isArray(value.reconciliationRequired)
      ? (value.reconciliationRequired as Record<string, unknown>[])
      : []
  )
    .filter((part) => part.creditId !== undefined)
    .map((part) => ({
      eventId: part.creditId,
      senderId: part.receiverId,
      receiverId: part.senderId,
      currency: part.currency,
      amountMinor: part.amountMinor,
    }));
  if (value.groupCredits !== undefined || excessCredits.length) {
    const credits: unknown = value.groupCredits ?? [];
    if (!Array.isArray(credits) || credits.length > 20000)
      throw new PersistenceError("UNAVAILABLE");
    const seen = new Set<string>();
    context.groupCredits = [...credits, ...excessCredits].map((part) => {
      if (
        !object(part) ||
        !uuid(part.eventId) ||
        !uuid(part.senderId) ||
        seen.has(`${part.eventId}:${part.senderId}`) ||
        !uuid(part.receiverId) ||
        part.senderId === part.receiverId ||
        !positive(part.amountMinor, 36) ||
        !["PEN", "USD"].includes(String(part.currency))
      )
        throw new PersistenceError("UNAVAILABLE");
      // Every credit must trace back to money or offsets that were confirmed.
      const { eventId, senderId, receiverId, currency } = part;
      const amount = BigInt(part.amountMinor);
      const reverses = (origin: {
        senderId: string | null;
        receiverId: string | null;
        currency: string;
        amountMinor: string;
      }) =>
        origin.senderId === receiverId &&
        origin.receiverId === senderId &&
        origin.currency === currency &&
        amount <= BigInt(origin.amountMinor);
      const traced =
        context.groupEvents?.some(
          (event) =>
            event.id === eventId &&
            event.state === "confirmed" &&
            reverses(event),
        ) ||
        context.crossSpaceMovements?.some(
          (movement) => movement.receiptId === eventId && reverses(movement),
        ) ||
        context.payments.some(
          (payment) =>
            payment.id === eventId &&
            payment.state === "confirmed" &&
            !payment.groupEventId &&
            reverses(payment),
        ) ||
        context.bilateralEvents?.some(
          (event) =>
            event.id === eventId &&
            event.state === "confirmed" &&
            event.currency === currency &&
            [event.participantId, event.counterpartyId].includes(senderId) &&
            [event.participantId, event.counterpartyId].includes(receiverId) &&
            amount <= BigInt(event.offsetMinor),
        );
      if (!traced) throw new PersistenceError("UNAVAILABLE");
      seen.add(`${part.eventId}:${part.senderId}`);
      return part as GroupCredit;
    });
  }
  if (value.groupApplications !== undefined) {
    if (
      !Array.isArray(value.groupApplications) ||
      value.groupApplications.length > 140000
    )
      throw new PersistenceError("UNAVAILABLE");
    const seen = new Set<string>();
    context.groupApplications = value.groupApplications.map((part) => {
      if (
        !object(part) ||
        !uuid(part.eventId) ||
        !uuid(part.expenseId) ||
        !uuid(part.senderId) ||
        !uuid(part.receiverId) ||
        part.senderId === part.receiverId ||
        !positive(part.amountMinor, 36) ||
        !["PEN", "USD"].includes(String(part.currency))
      )
        throw new PersistenceError("UNAVAILABLE");
      const event = context.groupEvents?.find((e) => e.id === part.eventId);
      const expense = context.expenses.find((e) => e.id === part.expenseId);
      const position = context.positions?.find(
        (p) =>
          p.expenseId === part.expenseId &&
          p.senderId === part.senderId &&
          p.receiverId === part.receiverId &&
          p.currency === part.currency,
      );
      const key = `${part.eventId}:${part.expenseId}:${part.senderId}:${part.receiverId}`;
      if (
        seen.has(key) ||
        !event ||
        event.state !== "confirmed" ||
        event.currency !== part.currency ||
        !expense ||
        !event.sources.some(
          (s) => s.expenseId === expense.id && s.version === expense.version,
        ) ||
        !position ||
        BigInt(part.amountMinor) > BigInt(position.confirmedMinor)
      )
        throw new PersistenceError("UNAVAILABLE");
      seen.add(key);
      return part as GroupApplication;
    });
    for (const position of context.positions ?? []) {
      const total = context.groupApplications
        .filter(
          (part) =>
            part.expenseId === position.expenseId &&
            part.senderId === position.senderId &&
            part.receiverId === position.receiverId &&
            part.currency === position.currency,
        )
        .reduce((sum, part) => sum + BigInt(part.amountMinor), 0n);
      if (total > BigInt(position.confirmedMinor))
        throw new PersistenceError("UNAVAILABLE");
    }
  }
  if (value.groupCycles !== undefined) {
    if (
      !Array.isArray(value.groupCycles) ||
      value.groupCycles.length > 140000 ||
      value.groupCycles.some(
        (cycle) =>
          !object(cycle) ||
          !["PEN", "USD"].includes(String(cycle.currency)) ||
          !Array.isArray(cycle.participantIds) ||
          cycle.participantIds.length < 2 ||
          cycle.participantIds.some(
            (id) => !uuid(id) || !context.participants.includes(id),
          ) ||
          new Set(cycle.participantIds).size !== cycle.participantIds.length,
      )
    )
      throw new PersistenceError("UNAVAILABLE");
    context.groupCycles = value.groupCycles as NonNullable<
      PaymentContext["groupCycles"]
    >;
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
      "group_version_conflict",
      "group_positions_conflict",
    ].includes(e.message as string)
  )
    throw new PersistenceError("STALE_VERSION");
  if (["23505", "40001", "40P01"].includes(code as string))
    throw new PersistenceError("CONFLICT");
  if (
    code === "55000" &&
    object(e) &&
    ["bilateral_event_required", "group_event_required"].includes(
      String(e.message),
    )
  )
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
        command.operation === "group-settle" ||
          command.operation === "group-consolidate" ||
          command.operation === "group-deny"
          ? "select app_api.mutate_group_payment($1::text,$2::uuid,$3::jsonb) as result"
          : command.operation === "settle" || command.operation === "deny"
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
