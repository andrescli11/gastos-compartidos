"use client";
import { useRef, useState, type KeyboardEvent } from "react";
import { matches } from "./contacts-workspace";
import { message, usersApi } from "./users-client";
import styles from "./users.module.css";

export type Choice = { id: string; name: string; phone?: string | null };

/** Choose several contacts, or add a new one without leaving the window. */
export default function ContactPicker({
  legend,
  contacts,
  chosen,
  csrf,
  disabled,
  onChoose,
  onAdded,
}: {
  legend: string;
  contacts: Choice[];
  chosen: string[];
  csrf: string;
  disabled: boolean;
  onChoose: (chosen: string[]) => void;
  /** Already saved, and meant to be chosen. */
  onAdded: (contact: Choice) => void;
}) {
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const newId = useRef<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const shown = contacts.filter(
    (person) => chosen.includes(person.id) || matches(search, person),
  );
  function close() {
    setAdding(false);
    setName("");
    setPhone("");
    setError("");
    newId.current = null;
    requestAnimationFrame(() => opener.current?.focus());
  }
  async function add() {
    if (busy || !name.trim()) return;
    const id = (newId.current ??= crypto.randomUUID());
    setBusy(true);
    setError("");
    try {
      await usersApi(
        "/api/contacts",
        { operation: "save", id, name, phone: phone.trim() || null },
        csrf,
      );
      onAdded({ id, name: name.trim(), phone: null });
      close();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }
  // Inside another form: Enter adds the contact instead of sending it.
  const enter = (event: KeyboardEvent) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    void add();
  };
  return (
    <fieldset className={styles.picker} disabled={disabled}>
      <legend>
        {legend}
        {chosen.length ? (
          <small>
            {chosen.length === 1 ? "1 elegido" : `${chosen.length} elegidos`}
          </small>
        ) : null}
      </legend>
      {contacts.length > 6 ? (
        <input
          type="search"
          aria-label="Buscar contacto"
          placeholder="Buscar contacto"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
        />
      ) : null}
      {shown.length ? (
        <ul>
          {shown.map((person) => (
            <li key={person.id}>
              <label>
                <input
                  type="checkbox"
                  checked={chosen.includes(person.id)}
                  onChange={(event) =>
                    onChoose(
                      event.target.checked
                        ? [...chosen, person.id]
                        : chosen.filter((id) => id !== person.id),
                    )
                  }
                />
                <span>{person.name}</span>
              </label>
            </li>
          ))}
        </ul>
      ) : contacts.length ? (
        <p className={styles.help}>Ningún contacto coincide.</p>
      ) : null}
      {adding ? (
        <div className={styles.newContact}>
          {error ? (
            <p role="alert" className="error">
              {error}
            </p>
          ) : null}
          <label>
            Nombre y apellido
            <input
              autoFocus
              autoComplete="off"
              maxLength={100}
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={enter}
            />
          </label>
          <label>
            Celular (opcional)
            <input
              type="tel"
              autoComplete="off"
              maxLength={24}
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              onKeyDown={enter}
            />
          </label>
          <div>
            <button
              type="button"
              className={styles.secondary}
              disabled={busy || !name.trim()}
              onClick={() => void add()}
            >
              {busy ? "Guardando…" : "Guardar contacto"}
            </button>
            <button type="button" className={styles.link} onClick={close}>
              Cancelar
            </button>
          </div>
        </div>
      ) : (
        <button
          ref={opener}
          type="button"
          className={styles.link}
          onClick={() => setAdding(true)}
        >
          + Nuevo contacto
        </button>
      )}
    </fieldset>
  );
}
