"use client";

import { useSyncExternalStore } from "react";
import { formatMoney, type Currency } from "@/domain/money";

/** A choice of this device: it holds no amounts and nothing of the account. */
const key = "gastos-compartidos:ocultar-montos";
const listeners = new Set<() => void>();
/** Without storage the choice lasts until the page is closed. */
let current: boolean | null = null;

function stored() {
  if (current !== null) return current;
  try {
    return localStorage.getItem(key) === "si";
  } catch {
    return false;
  }
}
function subscribe(listener: () => void) {
  const elsewhere = (event: StorageEvent) => {
    if (event.key !== key) return;
    current = null;
    listener();
  };
  listeners.add(listener);
  window.addEventListener("storage", elsewhere);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", elsewhere);
  };
}
export const useHiddenAmounts = () =>
  useSyncExternalStore(subscribe, stored, () => false);

export function hideAmounts(hidden: boolean) {
  current = hidden;
  try {
    if (hidden) localStorage.setItem(key, "si");
    else localStorage.removeItem(key);
  } catch {
    // It still applies to this visit.
  }
  listeners.forEach((listener) => listener());
}

/** Always the same length, so the size of the amount is not given away. */
export function Amount({
  value,
  currency,
  hidden,
}: {
  value: bigint;
  currency: Currency;
  hidden: boolean;
}) {
  if (!hidden) return formatMoney(value, currency);
  return (
    <>
      <span aria-hidden="true">{currency === "PEN" ? "S/" : "US$"} ••••</span>
      <span className="sr-only">
        monto oculto en {currency === "PEN" ? "soles" : "dólares"}
      </span>
    </>
  );
}
