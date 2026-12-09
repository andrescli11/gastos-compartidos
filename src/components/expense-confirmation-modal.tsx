"use client";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";

export default function ExpenseConfirmationModal({
  open,
  locked,
  returnFocusRef,
  onCancel,
  children,
  inline = false,
}: {
  open: boolean;
  locked: boolean;
  returnFocusRef: RefObject<HTMLElement | null>;
  onCancel: () => void;
  children: ReactNode;
  inline?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (inline) {
      if (open) document.getElementById("confirm-import-title")?.focus();
      else if (returnFocusRef.current?.isConnected)
        returnFocusRef.current.focus();
      return;
    }
    if (!dialog || !open) return;
    dialog.showModal();
    dialog.querySelector<HTMLHeadingElement>("h2")?.focus();
    const previous = document.body.style.overflow;
    const returnFocus = returnFocusRef.current;
    document.body.style.overflow = "hidden";
    return () => {
      dialog.close();
      document.body.style.overflow = previous;
      requestAnimationFrame(() => {
        if (returnFocus?.isConnected) returnFocus.focus();
      });
    };
  }, [open, returnFocusRef, inline]);
  if (inline)
    return open ? (
      <section className="entry-inline-confirmation">{children}</section>
    ) : null;
  return (
    <dialog
      ref={ref}
      className="payment-modal expense-confirmation-modal"
      aria-labelledby="confirm-import-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!locked) onCancel();
      }}
    >
      {children}
    </dialog>
  );
}
