"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowRightIcon, InfoIcon, XIcon } from "@phosphor-icons/react";
import type { PaymentContext } from "../server/payment-repository";
import { formatMoney, type Currency } from "../domain/money";
import type { Transfer } from "../domain/settlement";
import { groupSettlementBooks } from "../domain/group-settlement";

type Breakdown = {
  participantId: string;
  direction: "receivables" | "payables";
};
const dateText = (value: string | null) =>
  value ? value.slice(0, 10).split("-").reverse().join("/") : "—";
export default function GroupSettlementPanel({
  context,
  participants,
  hidden,
  participantId,
  admin,
  busy,
  currency,
  onCurrencyChange,
  onChoose,
  onConsolidate,
  onViewEvent,
}: {
  context: PaymentContext;
  participants: readonly { id: string; displayName: string }[];
  hidden: readonly string[];
  participantId: string;
  admin: boolean;
  busy: boolean;
  currency: Currency;
  onCurrencyChange: (currency: Currency) => void;
  onChoose: (transfer: Transfer) => void;
  onConsolidate: (currency: Currency) => void;
  onViewEvent: (id: string) => void;
}) {
  const [breakdown, setBreakdown] = useState<Breakdown | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const books = groupSettlementBooks(context),
    book = books[currency];
  const name = (id: string | null) =>
    participants.find((p) => p.id === id)?.displayName ?? "—";
  const row = breakdown
    ? book.rows.find((row) => row.participantId === breakdown.participantId)
    : null;
  const details = row && breakdown ? row[breakdown.direction] : [];
  const receivable = breakdown?.direction === "receivables";
  const detailTitle = `${receivable ? "Por cobrar" : "Por pagar"} de ${name(breakdown?.participantId ?? null)}`;
  const total = details.reduce((sum, item) => sum + item.amountMinor, 0n);
  useEffect(() => {
    if (!breakdown || !dialog.current) return;
    const element = dialog.current,
      previous = document.body.style.overflow,
      returnFocus = trigger.current;
    element.showModal();
    document.body.style.overflow = "hidden";
    element.querySelector<HTMLHeadingElement>("h2")?.focus();
    return () => {
      if (element.open) element.close();
      document.body.style.overflow = previous;
      if (returnFocus?.isConnected) returnFocus.focus();
    };
  }, [breakdown]);
  const current = book.rows.find((row) => row.participantId === participantId);
  const canConsolidate =
    admin || book.eligibleForZeroConsolidation.includes(participantId);
  return (
    <section className="group-settlement" aria-label="Saldos consolidados">
      <nav
        className="group-currency-selector"
        aria-label="Moneda del consolidado"
      >
        {(["PEN", "USD"] as const).map((value) => (
          <button
            key={value}
            type="button"
            disabled={busy}
            aria-current={currency === value ? "page" : undefined}
            onClick={() => {
              setBreakdown(null);
              onCurrencyChange(value);
            }}
          >
            {value === "PEN" ? "Soles (PEN)" : "Dólares (USD)"}
          </button>
        ))}
      </nav>
      {book.blocked && !book.blockReasons.includes("configuration") ? (
        <p className="notice" role="status">
          {book.blockReasons.includes("configuration")
            ? "El administrador debe elegir el modo de liquidación antes de registrar pagos."
            : book.blockReasons.includes("pending")
              ? `Hay pagos anteriores pendientes en ${currency}. Deben resolverse antes de consolidar esta moneda.`
              : "Hay pagos que requieren revisión administrativa antes de consolidar esta moneda."}
        </p>
      ) : null}
      <div className="group-settlement-columns">
        <section aria-labelledby="group-summary-heading">
          <h3 id="group-summary-heading">Resumen de saldos</h3>
          <p className="group-summary-caption">
            Saldos pendientes antes de consolidar
          </p>
          <div
            className="group-table-wrap"
            role="region"
            aria-label="Tabla de saldos del grupo"
            tabIndex={0}
          >
            <table
              className="group-summary-table"
              aria-label="Resumen de saldos"
            >
              <thead>
                <tr>
                  <th scope="col">Persona</th>
                  <th scope="col">Por cobrar</th>
                  <th scope="col">Por pagar</th>
                  <th scope="col">Saldo final</th>
                </tr>
              </thead>
              <tbody>
                {book.rows
                  .filter((row) => !hidden.includes(row.participantId))
                  .sort(
                    (a, b) =>
                      Number(b.participantId === participantId) -
                      Number(a.participantId === participantId),
                  )
                  .map((row) => (
                    <tr
                      key={row.participantId}
                      data-self={row.participantId === participantId}
                    >
                      <th scope="row">
                        {name(row.participantId)}
                        {row.participantId === participantId ? (
                          <span className="group-self-label">Tú</span>
                        ) : null}
                      </th>
                      {(["receivables", "payables"] as const).map(
                        (direction) => {
                          const amount =
                            direction === "receivables"
                              ? row.receivableMinor
                              : row.payableMinor;
                          return (
                            <td key={direction}>
                              {amount === 0n ? (
                                "—"
                              ) : (
                                <span className="group-summary-amount">
                                  {formatMoney(amount, currency)}
                                  <button
                                    type="button"
                                    className="group-detail-trigger"
                                    disabled={busy}
                                    aria-label={`Ver detalle ${direction === "receivables" ? "por cobrar" : "por pagar"} de ${name(row.participantId)}`}
                                    onClick={(event) => {
                                      trigger.current = event.currentTarget;
                                      setBreakdown({
                                        participantId: row.participantId,
                                        direction,
                                      });
                                    }}
                                  >
                                    <InfoIcon size={18} aria-hidden="true" />
                                  </button>
                                </span>
                              )}
                            </td>
                          );
                        },
                      )}
                      <td className="group-final-balance">
                        {row.balanceMinor === 0n
                          ? row.receivableMinor > 0n || row.payableMinor > 0n
                            ? "Neto cero"
                            : "Sin saldo"
                          : `${row.balanceMinor > 0n ? "Recibe" : "Debe"} ${formatMoney(row.balanceMinor < 0n ? -row.balanceMinor : row.balanceMinor, currency)}`}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
        <section className="group-payments" aria-label="Pagos consolidados">
          <h3>Pagos consolidados</h3>
          {book.transfers.length ? (
            <ul className="group-transfer-list">
              {book.transfers.map((transfer) => {
                const involved =
                  admin ||
                  transfer.senderId === participantId ||
                  transfer.receiverId === participantId;
                const receiving = transfer.receiverId === participantId;
                return (
                  <li
                    className="group-transfer"
                    key={`${transfer.senderId}:${transfer.receiverId}`}
                  >
                    <div>
                      <p className="group-transfer-people">
                        <span>{name(transfer.senderId)}</span>
                        <ArrowRightIcon size={16} aria-label="paga a" />
                        <span>{name(transfer.receiverId)}</span>
                      </p>
                      <p className="group-transfer-amount">
                        {formatMoney(transfer.amountMinor, currency)}
                        {transfer.senderId === participantId || receiving ? (
                          <span className="group-self-label">
                            {receiving ? "Tu cobro" : "Tu pago"}
                          </span>
                        ) : null}
                      </p>
                    </div>
                    {involved ? (
                      <button
                        type="button"
                        disabled={busy || book.blocked}
                        onClick={() => onChoose(transfer)}
                      >
                        {receiving ? "Registrar cobro" : "Registrar pago"}
                      </button>
                    ) : (
                      <span className="group-transfer-pending">
                        Por registrar
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="group-empty">
              No hay transferencias pendientes en {currency}.
            </p>
          )}
          {book.needsConsolidation ? (
            <div className="group-zero-consolidation">
              <p>
                Los saldos netos se equilibran. Falta registrar la consolidación
                de los gastos entre las personas involucradas.
              </p>
              {canConsolidate ? (
                <button
                  type="button"
                  disabled={busy || book.blocked}
                  onClick={() => onConsolidate(currency)}
                >
                  Consolidar saldos
                </button>
              ) : (
                <p>
                  La consolidación puede registrarla una de las personas
                  involucradas o el administrador.
                </p>
              )}
            </div>
          ) : null}
          {current ? (
            <section
              className="group-personal-summary"
              aria-label="Tu saldo consolidado"
            >
              <h4>Tu saldo consolidado</h4>
              <p>
                {current.balanceMinor === 0n
                  ? current.receivableMinor > 0n || current.payableMinor > 0n
                    ? "Tu saldo neto es cero. Queda pendiente consolidar obligaciones."
                    : "Tu saldo final está saldado."
                  : `${current.balanceMinor > 0n ? "Te corresponde recibir" : "Te corresponde pagar"} ${formatMoney(current.balanceMinor < 0n ? -current.balanceMinor : current.balanceMinor, currency)}.`}
              </p>
            </section>
          ) : null}
        </section>
      </div>
      {book.history.length ? (
        <section
          className="group-history"
          aria-label="Historial de pagos consolidados"
        >
          <h3>Historial de pagos consolidados</h3>
          <ul>
            {book.history.map((event) => (
              <li key={event.id}>
                <span>
                  {dateText(event.paidOn)} ·{" "}
                  {BigInt(event.amountMinor) === 0n
                    ? "Consolidación sin transferencia"
                    : `${name(event.senderId)} → ${name(event.receiverId)} · ${formatMoney(BigInt(event.amountMinor), event.currency)}`}{" "}
                  ·{" "}
                  {event.state === "rejected"
                    ? BigInt(event.amountMinor) === 0n
                      ? "Consolidación revertida"
                      : "Pago no recibido"
                    : "Registrado"}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onViewEvent(event.id)}
                >
                  Ver pago consolidado
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <dialog
        ref={dialog}
        className="group-breakdown-dialog"
        aria-labelledby="group-breakdown-title"
        onCancel={(event) => {
          event.preventDefault();
          setBreakdown(null);
        }}
      >
        <button
          type="button"
          className="group-breakdown-close"
          aria-label="Cerrar detalle"
          onClick={() => setBreakdown(null)}
        >
          <XIcon size={20} aria-hidden="true" />
        </button>
        <h2 id="group-breakdown-title" tabIndex={-1}>
          {detailTitle}
        </h2>
        <div className="group-table-wrap">
          <table className="group-breakdown-table">
            <thead>
              <tr>
                <th scope="col">Gasto</th>
                <th scope="col">Fecha</th>
                <th scope="col">Persona</th>
                <th scope="col">Importe</th>
              </tr>
            </thead>
            <tbody>
              {details.map((item) => (
                <tr key={item.id}>
                  <td>{item.description}</td>
                  <td>{dateText(item.spentOn)}</td>
                  <td>{name(item.counterpartyId)}</td>
                  <td>{formatMoney(item.amountMinor, currency)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={3} scope="row">
                  Total
                </th>
                <td>{formatMoney(total, currency)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <button type="button" onClick={() => setBreakdown(null)}>
          Cerrar
        </button>
      </dialog>
    </section>
  );
}
