"use client";

import { useEffect, useId, useRef } from "react";
import { formatMoney, parseMoney, type Currency } from "@/domain/money";

/** `part` is what was typed; null means the whole balance. */
export function readPart(
  part: string | null,
  total: bigint,
  currency: Currency,
): { amount: bigint } | { error: string } {
  if (part === null) return { amount: total };
  try {
    const amount = parseMoney(part.trim());
    return amount > total
      ? { error: `No puede ser mayor que ${formatMoney(total, currency)}.` }
      : { amount };
  } catch (cause) {
    return { error: (cause as Error).message };
  }
}

/** The whole balance or a part of it. */
export default function PaymentAmount({
  total,
  currency,
  receiving,
  part,
  disabled,
  onChange,
}: {
  total: bigint;
  currency: Currency;
  receiving: boolean;
  part: string | null;
  disabled: boolean;
  onChange: (part: string | null) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const typing = part !== null;
  useEffect(() => {
    if (typing) input.current?.focus();
  }, [typing]);
  const read = readPart(part, total, currency);
  const wrong = !!part?.trim() && "error" in read;
  return (
    <fieldset className="payment-amount" disabled={disabled}>
      <legend>{receiving ? "¿Cuánto recibiste?" : "¿Cuánto pagaste?"}</legend>
      <label className="payment-amount-choice">
        <input
          type="radio"
          name={id}
          checked={!typing}
          onChange={() => onChange(null)}
        />
        <span>Todo el saldo</span>
        <strong>{formatMoney(total, currency)}</strong>
      </label>
      <label className="payment-amount-choice">
        <input
          type="radio"
          name={id}
          checked={typing}
          onChange={() => onChange("")}
        />
        <span>Otro monto</span>
      </label>
      {typing ? (
        <div className="payment-amount-part">
          <label htmlFor={`${id}-part`}>
            {receiving ? "Monto recibido" : "Monto pagado"} (
            {currency === "PEN" ? "S/" : "US$"})
          </label>
          <input
            ref={input}
            id={`${id}-part`}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            maxLength={16}
            value={part}
            aria-invalid={wrong}
            aria-describedby={`${id}-left`}
            onChange={(event) => onChange(event.target.value)}
          />
          <p
            id={`${id}-left`}
            role="status"
            className={wrong ? "payment-amount-wrong" : undefined}
          >
            {"error" in read
              ? wrong
                ? read.error
                : `Hasta ${formatMoney(total, currency)}.`
              : read.amount === total
                ? "Es todo el saldo."
                : `Quedarán pendientes ${formatMoney(total - read.amount, currency)}.`}
          </p>
        </div>
      ) : null}
    </fieldset>
  );
}
