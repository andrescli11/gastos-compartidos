"use client";
import { PlusIcon, XIcon } from "@phosphor-icons/react";
import { useRef, useState } from "react";
import type { Session } from "./expense-row";
import styles from "./expense-entry.module.css";

/** Who shares a one-off expense: names of people who do not use the app. */
export default function LoosePeople({
  people,
  chosen,
  disabled,
  onChoose,
  onAdd,
}: {
  /** Everyone used before, without the person who writes. */
  people: Session["participants"];
  chosen: string[];
  disabled: boolean;
  onChoose: (ids: string[]) => void;
  /** Resolves to false when it could not be saved. */
  onAdd: (names: string[]) => Promise<boolean>;
}) {
  const [text, setText] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const names = text
    .split(/[,;\n]/)
    .map((name) => name.trim())
    .filter(Boolean);
  const rest = people.filter((person) => !chosen.includes(person.id));
  async function add() {
    if (disabled || !names.length) return;
    if (await onAdd(names)) setText("");
    requestAnimationFrame(() => field.current?.focus());
  }
  return (
    <div className={styles.people} role="group" aria-labelledby="loose-people">
      <span id="loose-people">¿Con quiénes lo compartes?</span>
      <ul className={styles.chips} aria-label="Participan">
        <li>Tú</li>
        {chosen.map((id) => {
          const name = people.find((person) => person.id === id)?.displayName;
          return (
            <li key={id}>
              <span>{name}</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={`Quitar a ${name}`}
                onClick={() => onChoose(chosen.filter((item) => item !== id))}
              >
                <XIcon size={16} aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <input
          ref={field}
          aria-label="Nombres de las personas"
          placeholder="Luis, Marta, Hugo"
          maxLength={1000}
          autoComplete="off"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <button
          className={styles.secondary}
          disabled={disabled || !names.length}
        >
          Añadir
        </button>
      </form>
      {rest.length ? (
        <details className={styles.earlier}>
          <summary>
            <span className={styles.link}>Personas anteriores</span>
          </summary>
          <ul className={styles.chips}>
            {rest.map((person) => (
              <li key={person.id}>
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`Añadir a ${person.displayName}`}
                  onClick={() => onChoose([...chosen, person.id])}
                >
                  <PlusIcon size={14} aria-hidden="true" /> {person.displayName}
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
