"use client";
import { useEffect, useRef, type ReactNode } from "react";

/** The one window where expenses are entered and edited, over the page. */
export default function ExpenseWindow({
  title,
  wide = false,
  children,
}: {
  /** Id of the heading that names it. */
  title: string;
  wide?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    const previous = document.body.style.overflow;
    dialog.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      dialog.close();
      document.body.style.overflow = previous;
      requestAnimationFrame(() => {
        if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
      });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`expense-window${wide ? " expense-window-wide" : ""}`}
      aria-labelledby={title}
      onCancel={(event) => {
        // A dismissed file picker also sends this event from its field.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        // Same path as the close button, with its warnings and locks.
        event.currentTarget
          .querySelector<HTMLButtonElement>("[data-close]")
          ?.click();
      }}
      onClose={(event) => {
        // Browsers force it shut on a second Escape; unsaved work stays.
        if (event.target === event.currentTarget && ref.current?.isConnected)
          ref.current.showModal();
      }}
    >
      {children}
    </dialog>
  );
}
