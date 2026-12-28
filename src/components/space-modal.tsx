"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";
import styles from "./spaces-home.module.css";

/** A short dialog over the page. */
export default function SpaceModal({
  title,
  subtitle,
  wide = false,
  children,
  onClose,
  locked = false,
}: {
  title: string;
  subtitle?: string;
  wide?: boolean;
  children: ReactNode;
  onClose: () => void;
  locked?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const target = dialog.current;
    const opener = document.activeElement;
    target?.showModal();
    return () => {
      target?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className={`${styles.page} ${styles.modal}${wide ? ` ${styles.wide}` : ""}`}
      aria-labelledby="spaces-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!locked) onClose();
      }}
    >
      <div className={styles.heading}>
        <h2 id="spaces-dialog-title">{title}</h2>
        <button
          type="button"
          className={styles.link}
          onClick={onClose}
          disabled={locked}
        >
          Cerrar
        </button>
      </div>
      {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}
      {children}
    </dialog>
  );
}
