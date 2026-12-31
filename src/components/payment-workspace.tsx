"use client";
import { canActFor, useSpaceApi } from "./space-client";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "next/link";
import { CaretRightIcon } from "@phosphor-icons/react";
import { useSearchParams } from "next/navigation";
import GroupSettlementPanel from "./group-settlement-panel";
import type { Transfer } from "../domain/settlement";
import PaymentAmount, { readPart } from "./payment-amount";
import PaymentModal from "./payment-modal";
import { useTripNavigation, useTripNavigationGuard } from "./trip-navigation";
import type {
  PaymentCommand,
  PaymentContext,
} from "../server/payment-repository";
import type { summarizePaymentLedger } from "../domain/payment-summary";
import type { ConfirmationWarning } from "../domain/payments";
import { bilateralCards } from "../domain/bilateral-settlement";
import { formatMoney, type Currency } from "../domain/money";
import {
  rememberPending,
  recoverPending,
  forgetPending,
  type PendingOperation,
} from "../domain/pending-operation";

type Session = {
  role: "participant" | "admin";
  participantId: string | null;
  participants: { id: string; displayName: string; managed?: boolean }[];
  csrfToken: string;
};
type Snapshot = {
  context: PaymentContext;
  summary: ReturnType<typeof summarizePaymentLedger>;
  warnings: { paymentId: string; codes: ConfirmationWarning[] }[];
};
type Card = ReturnType<typeof bilateralCards>[number];
type Event = Card["history"][number];
type LegacyPayment = PaymentContext["payments"][number];
type Detail =
  | { event: Event; expenseId?: string }
  | { legacy: LegacyPayment }
  | { groupId: string; expenseId?: string };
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
    signal: AbortSignal.timeout(15000),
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
const warningText: Record<ConfirmationWarning, string> = {
  SENDER_HAS_NO_NET_DEBT: "El emisor no tiene deuda neta.",
  RECEIVER_HAS_NO_NET_CREDIT: "El receptor no tiene crédito neto.",
  EXCEEDS_NET_DEBT: "El pago supera la deuda neta del emisor.",
  EXCEEDS_NET_CREDIT: "El pago supera el crédito neto del receptor.",
};
const money = (value: bigint | string, currency: Currency) =>
  formatMoney(BigInt(value), currency);
const signedMoney = (value: bigint, currency: Currency) =>
  `${value > 0n ? "+ " : value < 0n ? "− " : ""}${money(value < 0n ? -value : value, currency)}`;
const dateText = (value: string | null | undefined) =>
  value
    ? new Intl.DateTimeFormat("es-PE", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      }).format(new Date(`${value.slice(0, 10)}T12:00:00Z`))
    : "No disponible en el registro anterior";

function writeView(
  view: "person" | "group",
  currency: Currency,
  replace = false,
) {
  const url = new URL(window.location.href);
  if (view === "group") {
    url.searchParams.set("vista", "consolidado");
    url.searchParams.set("moneda", currency);
  } else {
    url.searchParams.set("vista", "persona");
    url.searchParams.delete("moneda");
  }
  window.history[replace ? "replaceState" : "pushState"](
    null,
    "",
    `${url.pathname}${url.search}${url.hash}`,
  );
}
export default function PaymentWorkspace({
  spaceId,
  loose = false,
  balanceType = "pair",
  typeControl,
}: {
  spaceId?: string;
  /** The view it opens with; the other one stays for reference. */
  balanceType?: "pair" | "group";
  typeControl?: (disabled: boolean) => ReactNode;
  /** Holds unrelated expenses: people without any are not listed. */
  loose?: boolean;
} = {}) {
  const scopedRequest = useSpaceApi(spaceId);
  const api = useCallback(
    <T,>(url: string, init?: RequestInit) =>
      scopedRequest(request<T>, url, init),
    [scopedRequest],
  );
  const pendingScope = spaceId ? (`payments:${spaceId}` as const) : "payments";

  const navigation = useTripNavigation();
  const revision = navigation?.revision ?? 0;
  const expireSession = navigation?.expire;
  const loadGeneration = useRef(0);
  const modalReturnFocus = useRef<HTMLElement | null>(null);
  const [session, setSession] = useState<Session | null>(null),
    [snapshot, setSnapshot] = useState<Snapshot | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [participant, setParticipant] = useState("");
  const [review, setReview] = useState<PendingOperation<PaymentCommand> | null>(
      null,
    ),
    [uncertain, setUncertain] = useState(false),
    [saving, setSaving] = useState(false),
    [message, setMessage] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null),
    [ack, setAck] = useState(false);
  /** What was typed when it is not the whole balance. */
  const [part, setPart] = useState<string | null>(null);
  const params = useSearchParams();
  // Between two people there is nobody else to net with: both views say the same.
  const canNet = !session || session.participants.length > 2;
  const requestedView =
    canNet &&
    (params.get("vista") ??
      (balanceType === "group" ? "consolidado" : "persona")) === "consolidado"
      ? "group"
      : "person";
  const requestedCurrency: Currency =
    params.get("moneda") === "USD" ? "USD" : "PEN";
  const [routeLock, setRouteLock] = useState<{
    view: "person" | "group";
    currency: Currency;
  } | null>(null);
  const protectedRoute = !!review || saving || uncertain;
  const view = protectedRoute
    ? (routeLock?.view ?? requestedView)
    : requestedView;
  const groupCurrency = protectedRoute
    ? (routeLock?.currency ?? requestedCurrency)
    : requestedCurrency;
  useEffect(() => {
    if (
      protectedRoute &&
      routeLock &&
      (requestedView !== routeLock.view ||
        requestedCurrency !== routeLock.currency)
    )
      writeView(routeLock.view, routeLock.currency, true);
  }, [protectedRoute, requestedView, requestedCurrency, routeLock]);
  const fail = useCallback(
    (cause: unknown) => {
      if (cause instanceof ApiError && cause.status === 401) {
        expireSession?.();
        setSession(null);
        setSnapshot(null);
        setReview(null);
        setDetail(null);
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
  const load = useCallback(() => {
    const generation = ++loadGeneration.current;
    return Promise.all([
      api<Session>("/api/session"),
      api<Snapshot>("/api/payments"),
    ])
      .then(async ([s, data]) => {
        const pending = await recoverPending<PaymentCommand>(
          s.csrfToken,
          sessionStorage,
          pendingScope,
        );
        if (generation !== loadGeneration.current) return;
        setSession(s);
        setSnapshot(data);
        setParticipant((previous) =>
          previous && s.participants.some((p) => p.id === previous)
            ? previous
            : (s.participantId ?? s.participants[0]?.id ?? ""),
        );
        if (pending) {
          const command = pending.command;
          if (command.operation.startsWith("group-")) {
            const currency =
              "currency" in command
                ? command.currency
                : (data.context.groupEvents?.find(
                    (event) => event.id === ("id" in command ? command.id : ""),
                  )?.currency ?? "PEN");
            setRouteLock({ view: "group", currency });
            writeView("group", currency, true);
          } else setRouteLock({ view: "person", currency: "PEN" });
          setReview(pending);
          setUncertain(true);
        }
      })
      .catch((cause) => {
        if (generation === loadGeneration.current) fail(cause);
      })
      .finally(() => {
        if (generation === loadGeneration.current) setLoading(false);
      });
  }, [api, fail, pendingScope]);
  function reload() {
    setLoading(true);
    setSnapshot(null);
    setError("");
    void load();
  }
  const invalidateLoad = useCallback(() => {
    loadGeneration.current++;
  }, []);
  useEffect(() => {
    void load();
    return invalidateLoad;
  }, [load, revision, invalidateLoad]);
  useEffect(() => {
    if (!saving && !uncertain && !review) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [saving, uncertain, review]);
  useTripNavigationGuard(() => {
    if (saving || uncertain || review) {
      setError(
        "Termina la revisión o comprueba la operación pendiente antes de salir.",
      );
      return false;
    }
    return true;
  });
  const name = (id: string | null) =>
    session?.participants.find((p) => p.id === id)?.displayName ?? "—";
  const blocked = !!review || saving;
  function captureFocus() {
    modalReturnFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
  }
  function prepare(command: PaymentCommand) {
    if (blocked) return;
    if (!detail) captureFocus();
    setDetail(null);
    setError("");
    setMessage("");
    setAck(false);
    setPart(null);
    setRouteLock({ view, currency: groupCurrency });
    setReview({ key: crypto.randomUUID(), command });
  }
  async function submit() {
    if (!session || !review || saving) return;
    const wasUncertain = uncertain;
    let operation = review;
    // An uncertain operation is always sent again exactly as it was.
    if (!uncertain && part !== null) {
      const command = review.command;
      const total =
        command.operation === "settle"
          ? command.expectedAmountMinor
          : command.operation === "group-settle"
            ? command.amountMinor
            : undefined;
      if (
        !total ||
        (command.operation !== "settle" && command.operation !== "group-settle")
      )
        return;
      const read = readPart(part, BigInt(total), command.currency);
      if ("error" in read) {
        setError(part.trim() ? read.error : "Escribe el monto.");
        return;
      }
      if (read.amount !== BigInt(total))
        operation = {
          ...review,
          command: { ...command, amountMinor: read.amount.toString() },
        };
    }
    const partial = operation !== review;
    setSaving(true);
    setError("");
    let sent = false,
      committed = false;
    try {
      await rememberPending(
        operation,
        session.csrfToken,
        sessionStorage,
        pendingScope,
      );
      sent = true;
      await api("/api/payments", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": operation.key,
          "X-CSRF-Token": session.csrfToken,
        },
        body: JSON.stringify(operation.command),
      });
      committed = true;
      try {
        forgetPending(sessionStorage, pendingScope);
      } catch {
        /* El servidor confirmó el resultado. */
      }
      setReview(null);
      setDetail(null);
      setUncertain(false);
      setMessage(
        partial
          ? "Pago registrado. Lo que falta sigue pendiente."
          : review.command.operation === "group-settle" ||
              review.command.operation === "group-consolidate"
            ? "Consolidación registrada. Los saldos se actualizaron."
            : review.command.operation === "group-deny"
              ? "Registro de consolidación revertido. Los saldos se recalcularon conservando los demás pagos."
              : review.command.operation === "settle"
                ? "Liquidación registrada. Los saldos se actualizaron."
                : review.command.operation === "deny"
                  ? "Registro revertido. Los gastos vuelven al saldo pendiente."
                  : "Operación registrada.",
      );
      setSnapshot(await api<Snapshot>("/api/payments"));
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) fail(cause);
      else if (
        cause instanceof ApiError &&
        cause.status === 409 &&
        cause.code === "STALE_VERSION"
      ) {
        try {
          forgetPending(sessionStorage, pendingScope);
        } catch {}
        setReview(null);
        setDetail(null);
        setUncertain(false);
        setAck(false);
        setMessage(
          "Los saldos cambiaron. Revisa los importes vigentes antes de volver a registrar.",
        );
        setLoading(true);
        await load();
      } else if (
        !committed &&
        sent &&
        (wasUncertain || !(cause instanceof ApiError) || cause.status >= 500)
      ) {
        setReview(operation);
        setUncertain(true);
        setError(
          "El resultado es incierto. Reintenta esta misma operación para comprobarlo sin duplicarla.",
        );
      } else {
        if (!wasUncertain) {
          try {
            forgetPending(sessionStorage, pendingScope);
          } catch {}
          setReview(null);
        }
        fail(cause);
      }
    } finally {
      setSaving(false);
    }
  }
  if (loading)
    return (
      <main>
        <p role="status">Cargando liquidación…</p>
      </main>
    );
  if (!session || !snapshot)
    return (
      <main>
        <h1>Liquidación</h1>
        <p role="alert">{error || "No se pudo actualizar el libro."}</p>
        <button onClick={reload}>Volver a cargar</button>
        <p>
          <Link href="/entrar">Acceso privado</Link>
        </p>
      </main>
    );
  const { context, summary } = snapshot;
  const crossSpaceHistory = (context.crossSpaceMovements ?? []).filter(
    (movement) =>
      canActFor(session, movement.senderId) ||
      canActFor(session, movement.receiverId),
  );

  const admin = session.role === "admin",
    involved = new Set([
      session.participantId,
      ...context.expenses.flatMap((e) => [
        e.payerId,
        ...e.splits.map((part) => part.participantId),
      ]),
      ...[...context.payments, ...(context.crossSpaceMovements ?? [])].flatMap(
        (p) => [p.senderId, p.receiverId],
      ),
    ]),
    hidden = loose
      ? context.participants.filter((id) => !involved.has(id))
      : [],
    selectable = session.participants.filter(
      (p) => canActFor(session, p.id) && !hidden.includes(p.id),
    ),
    currentParticipant = selectable.some((p) => p.id === participant)
      ? participant
      : (session.participantId ?? "");
  const cards = bilateralCards(context, currentParticipant);
  const settle = review?.command.operation === "settle" ? review.command : null;
  const groupSettle =
    review?.command.operation === "group-settle" ? review.command : null;
  const groupConsolidate =
    review?.command.operation === "group-consolidate" ? review.command : null;
  const groupDenyCommand =
    review?.command.operation === "group-deny" ? review.command : null;
  const groupDeny = groupDenyCommand
    ? (context.groupEvents?.find((event) => event.id === groupDenyCommand.id) ??
      null)
    : null;
  const receivingGroup = groupSettle?.receiverId === session.participantId;
  const detailGroup =
    detail && "groupId" in detail
      ? (context.groupEvents?.find((event) => event.id === detail.groupId) ??
        null)
      : null;
  const groupCanDeny =
    detailGroup?.state === "confirmed" &&
    (admin ||
      (BigInt(detailGroup.amountMinor) > 0n
        ? canActFor(session, detailGroup.receiverId)
        : detailGroup.involvedParticipants.some((id) =>
            canActFor(session, id),
          )));
  const reviewCard = settle
    ? cards.find((c) => c.counterpartyId === settle.counterpartyId)
    : null;
  const reviewRow =
    settle?.kind === "expense"
      ? reviewCard?.rows.find(
          (r) =>
            r.expenseId === settle.expenseId && r.currency === settle.currency,
        )
      : null;
  const reviewAmount = settle
    ? (reviewRow?.remainingMinor ?? reviewCard?.totals[settle.currency] ?? 0n)
    : 0n;
  const reviewRows =
    settle && reviewCard
      ? reviewCard.rows.filter(
          (r) =>
            r.currency === settle.currency &&
            r.remainingMinor !== 0n &&
            (settle.kind === "net" || r.expenseId === settle.expenseId),
        )
      : [];
  const credit = reviewRows.reduce(
    (total, row) => total + (row.remainingMinor > 0n ? row.remainingMinor : 0n),
    0n,
  );
  const debt = reviewRows.reduce(
    (total, row) =>
      total + (row.remainingMinor < 0n ? -row.remainingMinor : 0n),
    0n,
  );
  const offset = credit < debt ? credit : debt;
  const confirmId =
    review?.command.operation === "confirm" ? review.command.id : null;
  const warnings = confirmId
    ? (snapshot.warnings.find((w) => w.paymentId === confirmId)?.codes ?? [])
    : [];
  const detailEvent = detail && "event" in detail ? detail.event : null;
  const detailLegacy = detail && "legacy" in detail ? detail.legacy : null;
  const detailExpense =
    detail && "event" in detail && detail.expenseId
      ? (context.expenses.find((e) => e.id === detail.expenseId) ??
        context.positions?.find((p) => p.expenseId === detail.expenseId))
      : null;
  const eventCanDeny =
    detailEvent?.state === "confirmed" &&
    (admin ||
      (detailEvent.receiverId
        ? canActFor(session, detailEvent.receiverId)
        : canActFor(session, detailEvent.participantId) ||
          canActFor(session, detailEvent.counterpartyId)));
  const legacyCanReview =
    !!detailLegacy && canActFor(session, detailLegacy.receiverId);
  function choose(card: Card, currency: Currency, expenseId?: string) {
    if (
      blocked ||
      !summary.configurationChosen ||
      card.reconciliationRequired[currency]
    )
      return;
    prepare({
      operation: "settle",
      participantId: currentParticipant,
      counterpartyId: card.counterpartyId,
      currency,
      kind: expenseId ? "expense" : "net",
      ...(expenseId
        ? { expenseId }
        : {
            expectedAmountMinor: (card.totals[currency] < 0n
              ? -card.totals[currency]
              : card.totals[currency]
            ).toString(),
          }),
      expectedLedgerVersion: context.ledgerVersion,
    });
  }
  function chooseGroup(transfer: Transfer) {
    if (blocked) return;
    prepare({
      operation: "group-settle",
      senderId: transfer.senderId,
      receiverId: transfer.receiverId,
      amountMinor: transfer.amountMinor.toString(),
      currency: transfer.currency,
      expectedLedgerVersion: context.ledgerVersion,
    });
  }
  /** Why an amount is not just the person's own part of that expense. */
  function partNote(expenseId: string | null, counterpartyId: string) {
    const position = context.positions?.find(
      (one) =>
        one.expenseId === expenseId &&
        [one.senderId, one.receiverId].includes(currentParticipant) &&
        [one.senderId, one.receiverId].includes(counterpartyId),
    );
    const text = position?.covers
      ? `Incluye la parte de ${new Intl.ListFormat("es").format(
          position.covers.map((cover) => name(cover.participantId)),
        )}`
      : position?.paidToId
        ? `${name(position.receiverId)} paga esta parte a ${name(position.paidToId)}`
        : "";
    return text ? <small className="expense-part">{text}</small> : null;
  }
  function showDetail(value: Detail) {
    if (blocked) return;
    captureFocus();
    setError("");
    setDetail(value);
  }
  return (
    <main className="payment-workspace">
      <section className="settlement-view-intro">
        <h2>Saldos</h2>
        {canNet || view === "group" ? (
          <nav className="payment-view-tabs" aria-label="Vistas de saldos">
            <button
              type="button"
              aria-current={view === "person" ? "page" : undefined}
              disabled={blocked || uncertain}
              onClick={() => {
                setDetail(null);
                writeView("person", groupCurrency);
              }}
            >
              Por persona
            </button>
            <button
              type="button"
              aria-current={view === "group" ? "page" : undefined}
              disabled={blocked || uncertain}
              onClick={() => {
                setDetail(null);
                writeView("group", groupCurrency);
              }}
            >
              Consolidado
            </button>
          </nav>
        ) : null}
        {canNet ? typeControl?.(blocked || uncertain) : null}
        {view === "person" ? (
          balanceType === "group" ? (
            <p>
              Este espacio se liquida consolidado: lo que falta pagar está en
              «Consolidado». Aquí ves de dónde viene cada monto.
            </p>
          ) : (
            <p>Revisa lo que debes y te deben con cada persona.</p>
          )
        ) : null}
      </section>
      {error && !review && !detail ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
      {!summary.configurationChosen ? (
        <aside className="notice" role="status">
          El administrador debe elegir el modo de liquidación antes de registrar
          pagos.{" "}
          {admin ? (
            <Link href="/administrar/liquidacion">Configurar liquidación</Link>
          ) : null}
        </aside>
      ) : null}
      {view === "person" && (admin || selectable.length > 1) ? (
        <label className="settlement-participant">
          Participante para liquidar
          <select
            aria-label="Participante para liquidar"
            value={currentParticipant}
            disabled={blocked}
            onChange={(event) => {
              setParticipant(event.target.value);
              setDetail(null);
            }}
          >
            {selectable.map((p) => (
              <option key={p.id} value={p.id}>
                {p.displayName}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {view === "group" ? (
        <GroupSettlementPanel
          context={context}
          participants={session.participants}
          hidden={hidden}
          participantId={session.participantId ?? ""}
          admin={admin}
          busy={blocked || uncertain || !!detail}
          currency={groupCurrency}
          onCurrencyChange={(currency) => writeView("group", currency)}
          onChoose={chooseGroup}
          onConsolidate={(currency) =>
            prepare({
              operation: "group-consolidate",
              currency,
              expectedLedgerVersion: context.ledgerVersion,
            })
          }
          onViewEvent={(id) => showDetail({ groupId: id })}
        />
      ) : (
        <>
          <section
            className="settlement-pair-list"
            aria-label={`Liquidación de ${name(currentParticipant)}`}
          >
            {cards.map((card) => {
              const legacy = context.payments.filter(
                (p) =>
                  !p.groupEventId &&
                  ((p.senderId === currentParticipant &&
                    p.receiverId === card.counterpartyId) ||
                    (p.receiverId === currentParticipant &&
                      p.senderId === card.counterpartyId)) &&
                  !(context.bilateralEvents ?? []).some(
                    (event) => event.paymentId === p.id,
                  ),
              );
              return (
                <details
                  className="settlement-pair-card"
                  key={card.counterpartyId}
                >
                  <summary className="settlement-pair-summary">
                    <span className="settlement-pair-heading">
                      {name(card.counterpartyId)}
                    </span>
                    <span className="settlement-pair-totals">
                      {card.totals.PEN === 0n &&
                      card.totals.USD === 0n &&
                      !card.rows.some((row) => row.remainingMinor !== 0n) &&
                      !card.reconciliationRequired.PEN &&
                      !card.reconciliationRequired.USD &&
                      !legacy.some((payment) => payment.state === "pending") ? (
                        <span className="settlement-pair-cleared">
                          Sin saldo pendiente
                        </span>
                      ) : null}
                      {(["PEN", "USD"] as const).map((currency) => {
                        const net = card.totals[currency],
                          rows = card.rows.filter(
                            (r) =>
                              r.currency === currency &&
                              r.remainingMinor !== 0n,
                          ),
                          reciprocal =
                            net === 0n &&
                            rows.some((r) => r.remainingMinor > 0n) &&
                            rows.some((r) => r.remainingMinor < 0n);
                        if (net === 0n && !reciprocal) return null;
                        const reconciling =
                          card.reconciliationRequired[currency];
                        const pendingLegacy = legacy.some(
                          (p) =>
                            p.currency === currency && p.state === "pending",
                        );
                        return (
                          <span
                            className="settlement-currency-total"
                            key={currency}
                          >
                            {net !== 0n ? (
                              <span
                                className={
                                  net > 0n
                                    ? "settlement-balance-positive"
                                    : "settlement-balance-negative"
                                }
                              >
                                {net > 0n ? "Te debe" : "Le debes"}{" "}
                                <strong>
                                  {money(net < 0n ? -net : net, currency)}
                                </strong>
                              </span>
                            ) : (
                              <span>
                                Hay gastos por consolidar en {currency}
                              </span>
                            )}
                            <button
                              disabled={
                                blocked ||
                                !summary.configurationChosen ||
                                reconciling ||
                                pendingLegacy
                              }
                              type="button"
                              onClick={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                choose(card, currency);
                              }}
                            >
                              {reciprocal
                                ? `Consolidar gastos ${currency}`
                                : `Registrar ${net > 0n ? "cobro" : "pago"} ${currency}`}
                            </button>
                            {reconciling ? (
                              <span
                                className="settlement-reconciliation"
                                role="status"
                              >
                                Esta pareja requiere conciliación en {currency}.
                                El administrador debe revisar sus pagos
                                anteriores.
                              </span>
                            ) : null}
                            {pendingLegacy ? (
                              <span className="settlement-reconciliation">
                                Hay un pago anterior pendiente en {currency}.
                                Abre el historial para cerrarlo o rechazarlo
                                explícitamente.
                              </span>
                            ) : null}
                          </span>
                        );
                      })}
                    </span>
                    <span className="settlement-expand-label">
                      <CaretRightIcon size={16} aria-hidden="true" /> Ver gastos
                    </span>
                  </summary>
                  <div className="settlement-pair-body">
                    {card.rows.length ? (
                      <div className="settlement-table-wrap">
                        <table className="settlement-history-table">
                          <caption className="sr-only">
                            Gastos con {name(card.counterpartyId)}
                          </caption>
                          <thead>
                            <tr>
                              <th scope="col">Gasto</th>
                              <th scope="col">Fecha del gasto</th>
                              <th scope="col">Tu importe</th>
                              <th scope="col">Estado</th>
                              <th scope="col">Acción</th>
                            </tr>
                          </thead>
                          <tbody>
                            {card.rows.map((row) => {
                              const inPart =
                                row.kind === "expense" &&
                                row.remainingMinor !== 0n &&
                                row.remainingMinor !== row.amountMinor;
                              const paid = row.state === "paid",
                                event = row.eventId
                                  ? card.history.find(
                                      (e) => e.id === row.eventId,
                                    )
                                  : null;
                              const pendingLegacy = legacy.some(
                                (p) =>
                                  p.state === "pending" &&
                                  p.currency === row.currency &&
                                  (!p.expenseAllocations?.length ||
                                    p.expenseAllocations.some(
                                      (a) => a.expenseId === row.expenseId,
                                    )),
                              );
                              return (
                                <tr
                                  key={row.id}
                                  className={paid ? "settlement-row-paid" : ""}
                                >
                                  <td data-label="Gasto">
                                    {paid ? (
                                      <s>{row.description}</s>
                                    ) : (
                                      row.description
                                    )}
                                    {partNote(
                                      row.expenseId,
                                      card.counterpartyId,
                                    )}
                                  </td>
                                  <td data-label="Fecha del gasto">
                                    {dateText(row.spentOn)}
                                  </td>
                                  <td data-label="Tu importe">
                                    {paid ? (
                                      <s>
                                        {signedMoney(
                                          row.amountMinor,
                                          row.currency,
                                        )}
                                      </s>
                                    ) : (
                                      signedMoney(
                                        row.remainingMinor,
                                        row.currency,
                                      )
                                    )}
                                    {inPart ? (
                                      <small className="expense-part">
                                        de un total de{" "}
                                        {money(
                                          row.amountMinor < 0n
                                            ? -row.amountMinor
                                            : row.amountMinor,
                                          row.currency,
                                        )}
                                      </small>
                                    ) : null}
                                  </td>
                                  <td data-label="Estado">
                                    <span
                                      className={`settlement-status-badge${row.rejected ? " settlement-status-rejected" : ""}`}
                                    >
                                      {row.rejected
                                        ? "Pago no recibido"
                                        : row.kind === "group-credit" &&
                                            row.groupEventId
                                          ? "Crédito por pago consolidado"
                                          : paid
                                            ? "Pagado"
                                            : pendingLegacy
                                              ? "Pago anterior pendiente"
                                              : inPart
                                                ? "Pagado en parte"
                                                : "Pendiente"}
                                    </span>
                                  </td>
                                  <td data-label="Acción">
                                    {row.kind === "reconciliation" ? (
                                      <span>Conciliación administrativa</span>
                                    ) : row.kind === "group-credit" &&
                                      !row.groupEventId ? (
                                      <span>Se incluye al liquidar</span>
                                    ) : row.groupEventId ? (
                                      <button
                                        disabled={blocked}
                                        onClick={() =>
                                          showDetail({
                                            groupId: row.groupEventId!,
                                            ...(row.expenseId
                                              ? { expenseId: row.expenseId }
                                              : {}),
                                          })
                                        }
                                      >
                                        Ver pago consolidado
                                      </button>
                                    ) : paid && event ? (
                                      <button
                                        onClick={() =>
                                          showDetail({
                                            event,
                                            ...(row.expenseId
                                              ? { expenseId: row.expenseId }
                                              : {}),
                                          })
                                        }
                                        disabled={blocked}
                                      >
                                        Ver pago
                                      </button>
                                    ) : paid ? (
                                      <span>Pago anterior registrado</span>
                                    ) : (
                                      <button
                                        disabled={
                                          blocked ||
                                          pendingLegacy ||
                                          !summary.configurationChosen ||
                                          card.reconciliationRequired[
                                            row.currency
                                          ]
                                        }
                                        onClick={() =>
                                          choose(
                                            card,
                                            row.currency,
                                            row.expenseId ?? undefined,
                                          )
                                        }
                                      >
                                        Registrar{" "}
                                        {row.remainingMinor > 0n
                                          ? "cobro"
                                          : "pago"}
                                      </button>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                          <tfoot>
                            {(["PEN", "USD"] as const).map((currency) =>
                              card.totals[currency] !== 0n ? (
                                <tr
                                  className="settlement-currency-footer"
                                  key={currency}
                                >
                                  <th scope="row" colSpan={2}>
                                    Saldo pendiente {currency}
                                  </th>
                                  <td colSpan={3}>
                                    {signedMoney(
                                      card.totals[currency],
                                      currency,
                                    )}
                                  </td>
                                </tr>
                              ) : null,
                            )}
                          </tfoot>
                        </table>
                      </div>
                    ) : (
                      <p className="settlement-empty">
                        No hay gastos entre ustedes.
                      </p>
                    )}
                    {card.history.length || legacy.length ? (
                      <details
                        className="settlement-event-history"
                        open={legacy.some(
                          (payment) => payment.state === "pending",
                        )}
                      >
                        <summary>Historial de pagos</summary>
                        <section
                          className="settlement-event-list"
                          aria-label={`Historial de pagos con ${name(card.counterpartyId)}`}
                        >
                          {card.history
                            .filter((event) => event.source === "bilateral")
                            .map((event) => (
                              <div key={event.id}>
                                <span>
                                  {dateText(event.paidOn)} ·{" "}
                                  {BigInt(event.amountMinor) === 0n
                                    ? "Consolidación de gastos"
                                    : money(
                                        event.amountMinor,
                                        event.currency,
                                      )}{" "}
                                  ·{" "}
                                  {event.state === "rejected"
                                    ? "Pago no recibido"
                                    : "Registrado"}
                                </span>
                                <button
                                  disabled={blocked}
                                  onClick={() => showDetail({ event })}
                                >
                                  Ver pago
                                </button>
                              </div>
                            ))}
                          {legacy.map((payment) => (
                            <div key={payment.id}>
                              <span>
                                {money(payment.amountMinor, payment.currency)} ·{" "}
                                {payment.state === "pending"
                                  ? "Pago anterior pendiente"
                                  : payment.state === "rejected"
                                    ? "Pago no recibido"
                                    : payment.state === "voided"
                                      ? "Anulado"
                                      : "Pagado"}
                              </span>
                              <button
                                disabled={blocked}
                                onClick={() => showDetail({ legacy: payment })}
                              >
                                Ver pago
                              </button>
                            </div>
                          ))}
                        </section>
                      </details>
                    ) : null}
                  </div>
                </details>
              );
            })}
          </section>
          <section
            className="personal-balance-totals"
            aria-label="Tus saldos por moneda"
          >
            {(["PEN", "USD"] as const).map((currency) => {
              const amount = BigInt(
                summary.books[currency].balances.find(
                  (row) => row.participantId === currentParticipant,
                )?.amountMinor ?? "0",
              );
              if (amount === 0n) return null;
              return (
                <div className="personal-balance-total" key={currency}>
                  <p>
                    {currency} · {amount > 0n ? "Te deben" : "Debes"}
                  </p>
                  <strong>
                    {money(amount < 0n ? -amount : amount, currency)}
                  </strong>
                </div>
              );
            })}
          </section>
        </>
      )}
      {crossSpaceHistory.length > 0 && (
        <section className="settlement">
          <h2>Liquidaciones entre espacios</h2>
          <ul>
            {crossSpaceHistory.map((movement) => (
              <li
                key={`${movement.receiptId}:${movement.senderId}:${movement.currency}`}
              >
                {name(movement.senderId)} → {name(movement.receiverId)} ·{" "}
                {formatMoney(BigInt(movement.amountMinor), movement.currency)} ·{" "}
                {dateText(movement.appliedOn)}
              </li>
            ))}
          </ul>
        </section>
      )}
      <PaymentModal
        open={!!review || !!detail}
        locked={saving || uncertain}
        returnFocusRef={modalReturnFocus}
        step={
          detail
            ? "detail"
            : uncertain
              ? "uncertain"
              : (review?.command.operation ?? "review")
        }
        onCancel={() => {
          if (saving || uncertain) return;
          setReview(null);
          setDetail(null);
          setAck(false);
          setError("");
        }}
      >
        {detail ? (
          <section className="settlement-payment-detail">
            <h2 id="payment-modal-title" tabIndex={-1}>
              {detailGroup
                ? "Detalle del pago consolidado"
                : "Detalle del pago"}
            </h2>
            {detailGroup ? (
              <>
                <dl className="settlement-detail-list">
                  <div>
                    <dt>Fecha del pago</dt>
                    <dd>{dateText(detailGroup.paidOn)}</dd>
                  </div>
                  <div>
                    <dt>Fecha de registro</dt>
                    <dd>{dateText(detailGroup.createdAt)}</dd>
                  </div>
                  {BigInt(detailGroup.amountMinor) > 0n ? (
                    <>
                      <div>
                        <dt>Pagó</dt>
                        <dd>{name(detailGroup.senderId)}</dd>
                      </div>
                      <div>
                        <dt>Recibió</dt>
                        <dd>{name(detailGroup.receiverId)}</dd>
                      </div>
                      <div>
                        <dt>Importe real transferido</dt>
                        <dd>
                          {money(detailGroup.amountMinor, detailGroup.currency)}
                        </dd>
                      </div>
                    </>
                  ) : (
                    <div>
                      <dt>Operación</dt>
                      <dd>Consolidación sin transferencia de dinero</dd>
                    </div>
                  )}
                  <div>
                    <dt>Estado</dt>
                    <dd>
                      {detailGroup.state === "rejected"
                        ? BigInt(detailGroup.amountMinor) === 0n
                          ? "Consolidación revertida"
                          : "Pago no recibido"
                        : "Registrado"}
                    </dd>
                  </div>
                </dl>
                <h3>Gastos revisados</h3>
                <ul className="group-event-sources">
                  {detailGroup.sources.map((source) => (
                    <li key={`${source.expenseId}:${source.version}`}>
                      <span>{source.description}</span>
                      <span>Fecha del gasto: {dateText(source.spentOn)}</span>
                    </li>
                  ))}
                </ul>
                {detailGroup.allocations.length ? (
                  <>
                    <h3>Aplicación registrada por gasto</h3>
                    <ul>
                      {detailGroup.allocations.map((allocation, index) => (
                        <li
                          key={`${allocation.expenseId}:${allocation.senderId}:${index}`}
                        >
                          {detailGroup.sources.find(
                            (source) =>
                              source.expenseId === allocation.expenseId,
                          )?.description ?? "Gasto registrado"}{" "}
                          · {name(allocation.senderId)} →{" "}
                          {name(allocation.receiverId)} ·{" "}
                          {money(allocation.amountMinor, allocation.currency)}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
                {(context.groupCredits ?? []).some(
                  (credit) => credit.eventId === detailGroup.id,
                ) ? (
                  <>
                    <h3>Crédito pendiente de aplicar</h3>
                    <ul>
                      {(context.groupCredits ?? [])
                        .filter((credit) => credit.eventId === detailGroup.id)
                        .map((credit, index) => (
                          <li key={index}>
                            {name(credit.senderId)} → {name(credit.receiverId)}{" "}
                            · {money(credit.amountMinor, credit.currency)}
                          </li>
                        ))}
                    </ul>
                  </>
                ) : null}
                {groupCanDeny ? (
                  <button
                    className="danger-action"
                    disabled={blocked}
                    onClick={() =>
                      prepare({
                        operation: "group-deny",
                        id: detailGroup.id,
                        expectedPaymentVersion: detailGroup.version,
                        expectedLedgerVersion: context.ledgerVersion,
                      })
                    }
                  >
                    {BigInt(detailGroup.amountMinor) === 0n
                      ? "Revertir consolidación"
                      : "No recibí este pago"}
                  </button>
                ) : null}
              </>
            ) : null}
            {detailEvent ? (
              <>
                <dl className="settlement-detail-list">
                  {detailExpense ? (
                    <>
                      <div>
                        <dt>Gasto</dt>
                        <dd>{detailExpense.description}</dd>
                      </div>
                      <div>
                        <dt>Fecha del gasto</dt>
                        <dd>{dateText(detailExpense.spentOn)}</dd>
                      </div>
                    </>
                  ) : null}
                  <div>
                    <dt>Fecha del pago</dt>
                    <dd>{dateText(detailEvent.paidOn)}</dd>
                  </div>
                  <div>
                    <dt>Fecha de registro</dt>
                    <dd>{dateText(detailEvent.createdAt)}</dd>
                  </div>
                  <div>
                    <dt>Pagó</dt>
                    <dd>{name(detailEvent.senderId)}</dd>
                  </div>
                  <div>
                    <dt>Recibió</dt>
                    <dd>{name(detailEvent.receiverId)}</dd>
                  </div>
                  <div>
                    <dt>Importe real transferido</dt>
                    <dd>
                      {money(detailEvent.amountMinor, detailEvent.currency)}
                    </dd>
                  </div>
                  <div>
                    <dt>Descontado entre ustedes</dt>
                    <dd>
                      {money(detailEvent.offsetMinor, detailEvent.currency)}
                    </dd>
                  </div>
                  <div>
                    <dt>Estado</dt>
                    <dd>
                      {detailEvent.state === "rejected"
                        ? "Pago no recibido"
                        : "Registrado"}
                    </dd>
                  </div>
                </dl>
                <h3>Gastos incluidos</h3>
                <ul>
                  {detailEvent.allocations.map((allocation) => (
                    <li key={`${allocation.expenseId}:${allocation.senderId}`}>
                      {context.expenses.find(
                        (e) => e.id === allocation.expenseId,
                      )?.description ?? "Gasto registrado"}{" "}
                      ·{" "}
                      {dateText(
                        context.expenses.find(
                          (e) => e.id === allocation.expenseId,
                        )?.spentOn,
                      )}{" "}
                      · {name(allocation.senderId)} →{" "}
                      {name(allocation.receiverId)} ·{" "}
                      {money(allocation.amountMinor, detailEvent.currency)}
                    </li>
                  ))}
                </ul>
                {eventCanDeny ? (
                  <button
                    className="danger-action"
                    disabled={blocked}
                    onClick={() =>
                      prepare({
                        operation: "deny",
                        id: detailEvent.id,
                        expectedPaymentVersion: detailEvent.version,
                        expectedLedgerVersion: context.ledgerVersion,
                      })
                    }
                  >
                    {BigInt(detailEvent.amountMinor) === 0n
                      ? "Revertir consolidación"
                      : "No recibí este pago"}
                  </button>
                ) : null}
              </>
            ) : null}
            {detailLegacy ? (
              <>
                <p>Registro de pago anterior</p>
                <dl className="settlement-detail-list">
                  <div>
                    <dt>Pagó</dt>
                    <dd>{name(detailLegacy.senderId)}</dd>
                  </div>
                  <div>
                    <dt>Recibió</dt>
                    <dd>{name(detailLegacy.receiverId)}</dd>
                  </div>
                  <div>
                    <dt>Importe real</dt>
                    <dd>
                      {money(detailLegacy.amountMinor, detailLegacy.currency)}
                    </dd>
                  </div>
                  <div>
                    <dt>Fecha del pago</dt>
                    <dd>{dateText(detailLegacy.paidOn)}</dd>
                  </div>
                  <div>
                    <dt>Fecha de registro</dt>
                    <dd>{dateText(detailLegacy.createdAt)}</dd>
                  </div>
                  <div>
                    <dt>Estado</dt>
                    <dd>
                      {detailLegacy.state === "pending"
                        ? "Pago anterior pendiente"
                        : detailLegacy.state === "rejected"
                          ? "Pago no recibido"
                          : detailLegacy.state === "voided"
                            ? "Anulado"
                            : "Pagado"}
                    </dd>
                  </div>
                </dl>
                {detailLegacy.state === "pending" ? (
                  <p>
                    Este pago conserva su estado anterior. El receptor puede
                    cerrar explícitamente el registro si recibió el dinero o
                    rechazarlo.
                  </p>
                ) : null}
                {legacyCanReview && detailLegacy.state === "pending" ? (
                  <div className="actions">
                    <button
                      disabled={blocked || !summary.configurationChosen}
                      onClick={() =>
                        prepare({
                          operation: "confirm",
                          id: detailLegacy.id,
                          expectedPaymentVersion: detailLegacy.version,
                          expectedLedgerVersion: context.ledgerVersion,
                          reviewedLedgerVersion: context.ledgerVersion,
                        })
                      }
                    >
                      Cerrar pago anterior recibido
                    </button>
                    <button
                      disabled={blocked}
                      onClick={() =>
                        prepare({
                          operation: "deny",
                          id: detailLegacy.id,
                          expectedPaymentVersion: detailLegacy.version,
                          expectedLedgerVersion: context.ledgerVersion,
                        })
                      }
                    >
                      No recibí este pago
                    </button>
                  </div>
                ) : null}
                {legacyCanReview && detailLegacy.state === "confirmed" ? (
                  <button
                    disabled={blocked}
                    onClick={() =>
                      prepare({
                        operation: "deny",
                        id: detailLegacy.id,
                        expectedPaymentVersion: detailLegacy.version,
                        expectedLedgerVersion: context.ledgerVersion,
                      })
                    }
                  >
                    No recibí este pago
                  </button>
                ) : null}
              </>
            ) : null}
            <div className="actions">
              <button onClick={() => setDetail(null)}>Cerrar</button>
            </div>
          </section>
        ) : null}
        {review ? (
          <section className="confirmation" aria-label="Revisión de operación">
            <h2 id="payment-modal-title" tabIndex={-1}>
              {uncertain
                ? "Operación con resultado incierto"
                : groupSettle
                  ? receivingGroup
                    ? "Registrar cobro consolidado"
                    : "Registrar pago consolidado"
                  : groupConsolidate
                    ? "Consolidar saldos sin transferencia"
                    : groupDenyCommand
                      ? BigInt(groupDeny?.amountMinor ?? "1") === 0n
                        ? "Revertir consolidación"
                        : "Revisar pago no recibido"
                      : settle
                        ? reviewAmount === 0n
                          ? "Consolidar gastos"
                          : reviewAmount > 0n
                            ? "Registrar cobro"
                            : "Registrar pago"
                        : review.command.operation === "deny"
                          ? "¿Revertir este registro?"
                          : "Cerrar pago anterior recibido"}
            </h2>
            {groupSettle || groupConsolidate ? (
              <>
                {groupSettle ? (
                  <>
                    <p>
                      {name(groupSettle.senderId)} →{" "}
                      {name(groupSettle.receiverId)}
                    </p>
                    {uncertain ? (
                      <strong>
                        {money(groupSettle.amountMinor, groupSettle.currency)}
                      </strong>
                    ) : (
                      <PaymentAmount
                        total={BigInt(groupSettle.amountMinor)}
                        currency={groupSettle.currency}
                        receiving={receivingGroup}
                        part={part}
                        disabled={saving}
                        onChange={(value) => {
                          setError("");
                          setPart(value);
                        }}
                      />
                    )}
                    <p>
                      {receivingGroup
                        ? "Registra solo si ya recibiste el dinero."
                        : "Registra solo si ya realizaste la transferencia fuera del app."}{" "}
                      El pago quedará registrado al confirmar.
                    </p>
                    <label>
                      Fecha del pago (opcional)
                      <input
                        type="date"
                        disabled={saving || uncertain}
                        value={groupSettle.paidOn ?? ""}
                        onChange={(event) => {
                          const command = { ...groupSettle };
                          delete command.paidOn;
                          setReview({
                            ...review,
                            command: event.target.value
                              ? { ...command, paidOn: event.target.value }
                              : command,
                          });
                        }}
                      />
                    </label>
                    <p className="hint">
                      Si la dejas vacía, se usará la fecha de hoy.
                    </p>
                  </>
                ) : (
                  <>
                    <p>
                      {admin
                        ? "Se consolidarán obligaciones del grupo que se equilibran entre sí."
                        : "Se consolidarán obligaciones que te involucran y se equilibran entre sí."}{" "}
                      No se registrará una transferencia de dinero.
                    </p>
                  </>
                )}
                {uncertain ? (
                  <p>
                    Se comprobará exactamente la operación original con su misma
                    clave. No prepares otro registro hasta conocer el resultado.
                  </p>
                ) : null}
              </>
            ) : groupDenyCommand ? (
              <p>
                {BigInt(groupDeny?.amountMinor ?? "1") === 0n
                  ? "Se revertirá esta consolidación sin registrar una transferencia de dinero. Se recalcularán las obligaciones conservando los demás pagos realizados."
                  : "Se revertirá este registro y se recalcularán los saldos. El historial conservará el pago no recibido y los demás pagos realizados seguirán registrados."}
              </p>
            ) : settle ? (
              <>
                <p>
                  Liquidación con {name(settle.counterpartyId)} ·{" "}
                  {settle.currency}
                </p>
                {reviewRow ? (
                  <p>
                    {reviewRow.description} · {dateText(reviewRow.spentOn)}
                  </p>
                ) : null}
                {uncertain ? (
                  <p>
                    Vuelve a comprobar este mismo registro con su clave
                    original. No prepares otro pago hasta conocer el resultado.
                  </p>
                ) : (
                  <>
                    {offset > 0n ? (
                      <p>
                        {settle.participantId === session.participantId
                          ? `${name(settle.counterpartyId)} te debe ${money(credit, settle.currency)} y tú le debes ${money(debt, settle.currency)}.`
                          : `${name(settle.counterpartyId)} le debe ${money(credit, settle.currency)} a ${name(settle.participantId)}, que le debe ${money(debt, settle.currency)}.`}{" "}
                        {reviewAmount !== 0n
                          ? `Se descuenta una deuda de la otra: quedan ${money(reviewAmount < 0n ? -reviewAmount : reviewAmount, settle.currency)}.`
                          : "Una deuda cancela la otra."}
                      </p>
                    ) : null}
                    {reviewAmount === 0n || settle.kind === "expense" ? (
                      <strong>
                        {reviewAmount === 0n
                          ? "Sin transferencia de dinero"
                          : money(
                              reviewAmount < 0n ? -reviewAmount : reviewAmount,
                              settle.currency,
                            )}
                      </strong>
                    ) : (
                      <PaymentAmount
                        total={reviewAmount < 0n ? -reviewAmount : reviewAmount}
                        currency={settle.currency}
                        receiving={reviewAmount > 0n}
                        part={part}
                        disabled={saving}
                        onChange={(value) => {
                          setError("");
                          setPart(value);
                        }}
                      />
                    )}
                    <p>
                      {reviewAmount > 0n
                        ? "Registra solo si ya recibiste el dinero."
                        : reviewAmount < 0n
                          ? "Registra solo si ya realizaste la transferencia fuera del app."
                          : "Confirma para saldar estos gastos recíprocos."}{" "}
                      El saldo se actualizará al guardar.
                    </p>
                  </>
                )}
                <label>
                  Fecha del pago (opcional)
                  <input
                    type="date"
                    disabled={saving || uncertain}
                    value={settle.paidOn ?? ""}
                    onChange={(event) => {
                      const base = { ...settle };
                      delete base.paidOn;
                      setReview({
                        ...review,
                        command: event.target.value
                          ? { ...base, paidOn: event.target.value }
                          : base,
                      });
                    }}
                  />
                </label>
                <p className="hint">
                  Si la dejas vacía, se usará la fecha de hoy.
                </p>
              </>
            ) : (
              <p>
                {uncertain
                  ? "Se comprobará exactamente la operación original. No prepares otro registro hasta conocer el resultado."
                  : review.command.operation === "deny"
                    ? "Los gastos de este registro volverán al saldo pendiente. El historial conservará el registro como pago no recibido."
                    : "Cierra este pago anterior solo si ya recibiste el dinero. Esta acción actualiza el saldo."}
              </p>
            )}
            {warnings.map((warning) => (
              <p key={warning} role="alert">
                {warningText[warning]}
              </p>
            ))}
            {warnings.length && !uncertain ? (
              <label>
                <input
                  type="checkbox"
                  checked={ack}
                  disabled={saving || uncertain}
                  onChange={(event) => setAck(event.target.checked)}
                />
                He revisado las advertencias y los saldos vigentes.
              </label>
            ) : null}
            <div className="actions">
              <button
                disabled={saving || (!uncertain && warnings.length > 0 && !ack)}
                onClick={() => void submit()}
              >
                {saving
                  ? "Guardando…"
                  : uncertain
                    ? "Reintentar la misma operación"
                    : groupSettle
                      ? receivingGroup
                        ? "Confirmar cobro consolidado"
                        : "Confirmar pago consolidado"
                      : groupConsolidate
                        ? "Consolidar saldos"
                        : groupDenyCommand
                          ? BigInt(groupDeny?.amountMinor ?? "1") === 0n
                            ? "Confirmar reversión"
                            : "Confirmar pago no recibido"
                          : settle
                            ? reviewAmount === 0n
                              ? "Consolidar gastos"
                              : reviewAmount > 0n
                                ? "Registrar cobro"
                                : "Registrar pago"
                            : review.command.operation === "deny"
                              ? "Confirmar pago no recibido"
                              : "Cerrar pago anterior recibido"}
              </button>
              {!uncertain ? (
                <button
                  className="payment-cancel"
                  disabled={saving}
                  onClick={() => setReview(null)}
                >
                  Cancelar
                </button>
              ) : null}
            </div>
          </section>
        ) : null}
        {error && (review || detail) ? (
          <p role="alert" className="error">
            {error}
          </p>
        ) : null}
      </PaymentModal>
    </main>
  );
}
