"use client";
import { MinusIcon, PlusIcon } from "@phosphor-icons/react";
import { useState } from "react";
import type { Session } from "./expense-row";
import { usersApi } from "./users-client";
import type { Contact } from "./users-types";
import styles from "./expense-entry.module.css";

export const LOOSE_MAX = 50;
/** The ledger gives this name to whoever has none. */
export const unnamed = (name: string) => /^Persona \d+$/.test(name);

/** How many share a one-off expense. Their names are optional. */
export default function LoosePeople({
  people,
  chosen,
  count,
  question = "¿Entre cuántas personas?",
  disabled,
  onCount,
  onName,
}: {
  /** Everyone used before, without the person who writes. */
  people: Session["participants"];
  chosen: string[];
  /** Includes the person who writes. */
  count: number;
  question?: string;
  disabled: boolean;
  onCount: (count: number) => void;
  /** An empty name leaves that person unnamed again. */
  onName: (id: string, name: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [contacts, setContacts] = useState<Contact[] | null>(null);
  /** Only suggestions: the names can always be typed. */
  async function suggest() {
    if (contacts) return;
    setContacts([]);
    try {
      setContacts(
        (await usersApi<{ contacts: Contact[] }>("/api/contacts")).contacts,
      );
    } catch {}
  }
  const names = new Set(
    [
      ...people
        .filter((person) => !chosen.includes(person.id))
        .map((person) => person.displayName),
      ...(contacts ?? []).map((contact) => contact.name),
    ].filter(
      (name) =>
        !unnamed(name) &&
        !people.some(
          (person) => chosen.includes(person.id) && person.displayName === name,
        ),
    ),
  );
  function type(text: string) {
    setDraft(text);
    const value = /^\d{1,2}$/.test(text) ? Number(text) : 0;
    if (value >= 2 && value <= LOOSE_MAX) onCount(value);
  }
  function step(value: number) {
    setDraft(null);
    onCount(value);
  }
  return (
    <div className={styles.people}>
      <label htmlFor="loose-count">
        {question} <span>Contándote a ti</span>
      </label>
      <div className={styles.stepper}>
        <button
          type="button"
          className={styles.secondary}
          aria-label="Una persona menos"
          disabled={disabled || count <= 2}
          onClick={() => step(count - 1)}
        >
          <MinusIcon size={18} aria-hidden="true" />
        </button>
        <input
          id="loose-count"
          inputMode="numeric"
          autoComplete="off"
          maxLength={2}
          disabled={disabled}
          value={draft ?? String(count)}
          onFocus={(event) => event.target.select()}
          onChange={(event) => type(event.target.value)}
          onBlur={() => setDraft(null)}
        />
        <button
          type="button"
          className={styles.secondary}
          aria-label="Una persona más"
          disabled={disabled || count >= LOOSE_MAX}
          onClick={() => step(count + 1)}
        >
          <PlusIcon size={18} aria-hidden="true" />
        </button>
      </div>
      <details className={styles.names}>
        <summary>
          <span className={styles.link}>Poner nombres (opcional)</span>
        </summary>
        <div>
          {chosen.map((id) => {
            const name =
              people.find((person) => person.id === id)?.displayName ?? "";
            const saved = unnamed(name) ? "" : name;
            return (
              <input
                key={id}
                aria-label={`Nombre de ${name}`}
                placeholder={saved ? "Sin nombre" : name}
                list="loose-names"
                autoComplete="off"
                maxLength={100}
                disabled={disabled}
                defaultValue={saved}
                onFocus={() => void suggest()}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  const next = event.currentTarget.nextElementSibling;
                  if (next instanceof HTMLInputElement) next.focus();
                  else event.currentTarget.blur();
                }}
                onBlur={(event) => {
                  const field = event.target;
                  const value = field.value.trim();
                  if (value === saved) return;
                  void onName(id, value).then((done) => {
                    if (!done) field.value = saved;
                  });
                }}
              />
            );
          })}
          <datalist id="loose-names">
            {[...names].map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </div>
      </details>
    </div>
  );
}
