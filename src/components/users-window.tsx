"use client";
import { XIcon } from "@phosphor-icons/react";
import { useState, type ReactNode } from "react";
import { showPhone } from "@/domain/users";
import ExpenseWindow from "./expense-window";
import styles from "./users.module.css";

export function UsersWindow({
  title,
  busy = false,
  onClose,
  children,
}: {
  title: string;
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <ExpenseWindow title="users-window-title">
      <div className="space-people">
        <div className="space-people-head">
          <h2 id="users-window-title">{title}</h2>
          <button
            type="button"
            data-close
            aria-label="Cerrar"
            disabled={busy}
            onClick={onClose}
          >
            <XIcon size={22} aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </ExpenseWindow>
  );
}

/** A personal link, shown only once: just its hash is stored. */
export function PersonalLink({
  token,
  name,
  phone,
  kind,
}: {
  token: string;
  name: string;
  phone: string | null;
  kind: "contact" | "pin";
}) {
  const [copied, setCopied] = useState("");
  const link = `${window.location.origin}/invitacion#${token}`;
  const text =
    kind === "contact"
      ? `Te invito a compartir gastos conmigo. Crea tu usuario aquí: ${link}`
      : `Con este enlace puedes crear tu PIN para entrar a Gastos compartidos: ${link}`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied("Enlace copiado.");
    } catch {
      setCopied("No se pudo copiar. Selecciona el enlace y cópialo.");
    }
  }
  return (
    <div className={styles.form}>
      <p>
        {kind === "contact"
          ? `Envía este enlace solo a ${name}: es personal, sirve una vez y vence en 7 días.`
          : `Envía este enlace solo a ${name}: con él elige un PIN nuevo. Sirve una vez y vence en 24 horas.`}
      </p>
      <input
        readOnly
        aria-label="Enlace personal"
        value={link}
        onFocus={(event) => event.target.select()}
      />
      <a
        className={styles.primary}
        href={`https://wa.me/${phone ? phone.slice(1) : ""}?text=${encodeURIComponent(text)}`}
        target="_blank"
        rel="noopener noreferrer"
      >
        Enviar por WhatsApp
        {phone ? <small> al {showPhone(phone)}</small> : null}
      </a>
      <button
        type="button"
        className={styles.secondary}
        onClick={() => void copy()}
      >
        Copiar enlace
      </button>
      <p role="status" className={styles.help}>
        {copied}
      </p>
    </div>
  );
}
