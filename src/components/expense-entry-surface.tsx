"use client";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { XIcon } from "@phosphor-icons/react";

export default function ExpenseEntrySurface({
  modal,
  reviewing,
  locked,
  onCancel,
  returnFocusRef,
  children,
}: {
  modal: boolean;
  reviewing: boolean;
  locked: boolean;
  onCancel: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!modal || !ref.current) return;
    const dialog = ref.current;
    const previousFocus = document.activeElement;
    const returnFocus = returnFocusRef?.current;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("#expense-entry-title")?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
      requestAnimationFrame(() => {
        const target = returnFocus ?? previousFocus;
        if (target instanceof HTMLElement && target.isConnected) target.focus();
      });
    };
  }, [modal, returnFocusRef]);
  useEffect(() => {
    if (!modal) return;
    const dialog = ref.current;
    dialog?.scrollTo({ top: 0 });
    dialog
      ?.querySelector<HTMLElement>(
        reviewing ? "#confirm-import-title" : "#expense-entry-title",
      )
      ?.focus();
  }, [modal, reviewing]);
  if (!modal) return <main className="expense-entry-page">{children}</main>;
  return (
    <dialog
      ref={ref}
      className="expense-entry-dialog"
      aria-labelledby={
        reviewing ? "confirm-import-title" : "expense-entry-title"
      }
      onCancel={(event) => {
        event.preventDefault();
        if (!locked) onCancel();
      }}
    >
      <button
        className="expense-entry-close"
        aria-label={
          reviewing ? "Volver al formulario" : "Cerrar registro de gastos"
        }
        disabled={locked}
        onClick={onCancel}
      >
        <XIcon size={23} aria-hidden="true" />
      </button>
      {children}
    </dialog>
  );
}
