"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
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
  participants: { id: string; displayName: string }[];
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
type Detail = { event: Event; expenseId?: string } | { legacy: LegacyPayment };
class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}
async function api<T>(url: string, init?: RequestInit): Promise<T> {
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

export default function PaymentWorkspace() {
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
          forgetPending(sessionStorage, "payments");
        } catch {}
        setError("La sesión terminó. Vuelve a entrar con tu enlace privado.");
      } else
        setError(
          cause instanceof ApiError
            ? cause.message
            : "No se pudo conectar. Inténtalo de nuevo.",
        );
    },
    [expireSession],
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
          "payments",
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
  }, [fail]);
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
    setReview({ key: crypto.randomUUID(), command });
  }
  async function submit() {
    if (!session || !review || saving) return;
    const wasUncertain = uncertain;
    setSaving(true);
    setError("");
    let sent = false,
      committed = false;
    try {
      await rememberPending(
        review,
        session.csrfToken,
        sessionStorage,
        "payments",
      );
      sent = true;
      await api("/api/payments", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": review.key,
          "X-CSRF-Token": session.csrfToken,
        },
        body: JSON.stringify(review.command),
      });
      committed = true;
      try {
        forgetPending(sessionStorage, "payments");
      } catch {
        /* El servidor confirmó el resultado. */
      }
      setReview(null);
      setDetail(null);
      setUncertain(false);
      setMessage(
        review.command.operation === "settle"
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
          forgetPending(sessionStorage, "payments");
        } catch {}
        setReview(null);
        setDetail(null);
        setUncertain(false);
        setAck(false);
        setMessage(
          "Los saldos cambiaron. Revisa esta pareja y moneda antes de volver a registrar.",
        );
        setLoading(true);
        await load();
      } else if (
        !committed &&
        sent &&
        (wasUncertain || !(cause instanceof ApiError) || cause.status >= 500)
      ) {
        setUncertain(true);
        setError(
          "El resultado es incierto. Reintenta esta misma operación para comprobarlo sin duplicarla.",
        );
      } else {
        if (!wasUncertain) {
          try {
            forgetPending(sessionStorage, "payments");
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
  const admin = session.role === "admin",
    currentParticipant = admin ? participant : (session.participantId ?? "");
  const cards = bilateralCards(context, currentParticipant);
  const settle = review?.command.operation === "settle" ? review.command : null;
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
        ? session.participantId === detailEvent.receiverId
        : session.participantId === detailEvent.participantId ||
          session.participantId === detailEvent.counterpartyId));
  const legacyCanReview =
    !!detailLegacy &&
    (admin || session.participantId === detailLegacy.receiverId);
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
      ...(expenseId ? { expenseId } : {}),
      expectedLedgerVersion: context.ledgerVersion,
    });
  }
  function showDetail(value: Detail) {
    if (blocked) return;
    captureFocus();
    setError("");
    setDetail(value);
  }
  return (
    <main>
      <section className="settlement-view-intro">
        <h2>Saldos</h2>
        <p>
          Revisa lo que debes y te deben con cada persona. Registra los pagos
          que ya realizaron fuera del app.
        </p>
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
      {admin ? (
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
            {session.participants.map((p) => (
              <option key={p.id} value={p.id}>
                {p.displayName}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <section
        className="settlement-pair-list"
        aria-label={`Liquidación de ${name(currentParticipant)}`}
      >
        {cards.map((card) => {
          const legacy = context.payments.filter(
            (p) =>
              ((p.senderId === currentParticipant &&
                p.receiverId === card.counterpartyId) ||
                (p.receiverId === currentParticipant &&
                  p.senderId === card.counterpartyId)) &&
              !(context.bilateralEvents ?? []).some(
                (event) => event.paymentId === p.id,
              ),
          );
          return (
            <details className="settlement-pair-card" key={card.counterpartyId}>
              <summary className="settlement-pair-summary">
                <span className="settlement-pair-heading">
                  Liquidación con {name(card.counterpartyId)}
                </span>
                <span className="settlement-pair-totals">
                  {card.totals.PEN === 0n &&
                  card.totals.USD === 0n &&
                  !card.rows.some((row) => row.remainingMinor !== 0n) &&
                  !card.reconciliationRequired.PEN &&
                  !card.reconciliationRequired.USD &&
                  !legacy.some((payment) => payment.state === "pending") ? (
                    <span className="settlement-status-badge">Saldado</span>
                  ) : null}
                  {(["PEN", "USD"] as const).map((currency) => {
                    const net = card.totals[currency],
                      rows = card.rows.filter(
                        (r) =>
                          r.currency === currency && r.remainingMinor !== 0n,
                      ),
                      reciprocal =
                        net === 0n &&
                        rows.some((r) => r.remainingMinor > 0n) &&
                        rows.some((r) => r.remainingMinor < 0n);
                    if (net === 0n && !reciprocal) return null;
                    const reconciling = card.reconciliationRequired[currency];
                    const pendingLegacy = legacy.some(
                      (p) => p.currency === currency && p.state === "pending",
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
                          <span>Hay gastos por compensar en {currency}</span>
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
                            ? `Compensar gastos ${currency}`
                            : `Registrar ${net > 0n ? "cobro" : "pago"} ${currency}`}
                        </button>
                        {reconciling ? (
                          <span
                            className="settlement-reconciliation"
                            role="status"
                          >
                            Esta pareja requiere conciliación en {currency}. El
                            administrador debe revisar sus pagos anteriores.
                          </span>
                        ) : null}
                        {pendingLegacy ? (
                          <span className="settlement-reconciliation">
                            Hay un pago anterior pendiente en {currency}. Abre
                            el historial para cerrarlo o rechazarlo
                            explícitamente.
                          </span>
                        ) : null}
                      </span>
                    );
                  })}
                </span>
                <span className="settlement-expand-label">
                  Ver gastos <span aria-hidden="true">⌄</span>
                </span>
              </summary>
              <div className="settlement-pair-body">
                {card.rows.length ? (
                  <div className="settlement-table-wrap">
                    <table className="settlement-history-table">
                      <caption>Gastos con {name(card.counterpartyId)}</caption>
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
                          const paid = row.state === "paid",
                            event = row.eventId
                              ? card.history.find((e) => e.id === row.eventId)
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
                              </td>
                              <td data-label="Fecha del gasto">
                                {dateText(row.spentOn)}
                              </td>
                              <td data-label="Tu importe">
                                {paid ? (
                                  <s>
                                    {signedMoney(row.amountMinor, row.currency)}
                                  </s>
                                ) : (
                                  signedMoney(row.remainingMinor, row.currency)
                                )}
                              </td>
                              <td data-label="Estado">
                                <span
                                  className={`settlement-status-badge${row.rejected ? " settlement-status-rejected" : ""}`}
                                >
                                  {row.rejected
                                    ? "Pago no recibido"
                                    : paid
                                      ? "Pagado"
                                      : pendingLegacy
                                        ? "Pago anterior pendiente"
                                        : "Pendiente"}
                                </span>
                              </td>
                              <td data-label="Acción">
                                {row.kind === "reconciliation" ? (
                                  <span>Conciliación administrativa</span>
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
                                      card.reconciliationRequired[row.currency]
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
                                    {row.remainingMinor > 0n ? "cobro" : "pago"}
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
                                {signedMoney(card.totals[currency], currency)}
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
                  <section
                    className="settlement-event-list"
                    aria-label={`Historial de pagos con ${name(card.counterpartyId)}`}
                  >
                    <h3>Historial de pagos</h3>
                    {card.history
                      .filter((event) => event.source === "bilateral")
                      .map((event) => (
                        <div key={event.id}>
                          <span>
                            {dateText(event.paidOn)} ·{" "}
                            {BigInt(event.amountMinor) === 0n
                              ? "Compensación de gastos"
                              : money(event.amountMinor, event.currency)}{" "}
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
                ) : null}
              </div>
            </details>
          );
        })}
      </section>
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
              Detalle del pago
            </h2>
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
                    <dt>Compensación en cada sentido</dt>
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
                      ? "Revertir compensación"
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
                : settle
                  ? reviewAmount === 0n
                    ? "Compensar gastos"
                    : reviewAmount > 0n
                      ? "Registrar cobro"
                      : "Registrar pago"
                  : review.command.operation === "deny"
                    ? "¿Revertir este registro?"
                    : "Cerrar pago anterior recibido"}
            </h2>
            {settle ? (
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
                    <strong>
                      {reviewAmount === 0n
                        ? "Sin transferencia de dinero"
                        : money(
                            reviewAmount < 0n ? -reviewAmount : reviewAmount,
                            settle.currency,
                          )}
                    </strong>
                    {offset > 0n ? (
                      <p>
                        Se compensarán {money(offset, settle.currency)} de
                        gastos en cada sentido.{" "}
                        {reviewAmount !== 0n
                          ? `La única transferencia real será de ${money(reviewAmount < 0n ? -reviewAmount : reviewAmount, settle.currency)}.`
                          : "No se registrará un pago de dinero."}
                      </p>
                    ) : null}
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
                    : settle
                      ? reviewAmount === 0n
                        ? "Compensar gastos"
                        : reviewAmount > 0n
                          ? "Registrar cobro"
                          : "Registrar pago"
                      : review.command.operation === "deny"
                        ? "Confirmar pago no recibido"
                        : "Cerrar pago anterior recibido"}
              </button>
              {!uncertain ? (
                <button disabled={saving} onClick={() => setReview(null)}>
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
