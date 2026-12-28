"use client";

import { UserPlusIcon, XIcon } from "@phosphor-icons/react";
import { useRef, useState, type FormEvent } from "react";
import ExpenseWindow from "./expense-window";
import { unnamed } from "./loose-people";
import { spaceApi, spaceCommand } from "./spaces-home";

type Person = { id: string; name: string; member: boolean; guest: boolean };

/** Beside the name of the space, for whoever may add people to it. */
export function SpacePeople({
  space,
  csrf,
  canLeave,
  refresh,
}: {
  space: string;
  csrf: string;
  canLeave: () => boolean;
  /** Called on closing when somebody was added. */
  refresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [people, setPeople] = useState<Person[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const added = useRef(false);
  const submitKey = useRef<string | null>(null);

  async function load() {
    setPeople((await spaceApi<{ people: Person[] }>("?space=" + space)).people);
  }
  async function show() {
    if (!canLeave()) return;
    added.current = false;
    setOpen(true);
    setNotice("");
    setError("");
    try {
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    }
  }
  async function add(event: FormEvent<HTMLFormElement>, guest: boolean) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setNotice("");
    setError("");
    const form = event.currentTarget;
    const fields = new FormData(form);
    const key = (submitKey.current ??= crypto.randomUUID());
    try {
      await spaceCommand(csrf, key, {
        operation: "member",
        space,
        person: guest ? key : fields.get("person"),
        ...(guest ? { guest: fields.get("guest") } : {}),
      });
      form.reset();
      submitKey.current = null;
      added.current = true;
      setNotice("Participante agregado.");
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const changed = () => {
    submitKey.current = null;
  };
  // «Persona 2» only stands for somebody of a one-off expense.
  const available = (people ?? []).filter(
    (person) => !person.member && !(person.guest && unnamed(person.name)),
  );
  return (
    <>
      <button
        type="button"
        className="space-people-open"
        aria-label="Participantes"
        title="Ver y agregar participantes"
        aria-haspopup="dialog"
        onClick={() => void show()}
      >
        <UserPlusIcon size={26} aria-hidden="true" />
      </button>
      {open && (
        <ExpenseWindow title="space-people-title">
          <div className="space-people">
            <div className="space-people-head">
              <h2 id="space-people-title">Participantes</h2>
              <button
                type="button"
                data-close
                aria-label="Cerrar"
                disabled={busy}
                onClick={() => {
                  setOpen(false);
                  if (added.current) refresh();
                }}
              >
                <XIcon size={22} aria-hidden="true" />
              </button>
            </div>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {notice && <p role="status">{notice}</p>}
            {!people && !error && <p role="status">Cargando participantes…</p>}
            {people && (
              <>
                <ul>
                  {people
                    .filter((person) => person.member)
                    .map((person) => (
                      <li key={person.id}>
                        <span>{person.name}</span>
                        {person.guest && <small>Sin acceso</small>}
                      </li>
                    ))}
                </ul>
                <h3>Agregar</h3>
                {available.length > 0 && (
                  <form
                    onChange={changed}
                    onSubmit={(event) => void add(event, false)}
                  >
                    <label>
                      Persona existente
                      <select name="person" required defaultValue="">
                        <option value="">Seleccionar</option>
                        {available.map((person) => (
                          <option key={person.id} value={person.id}>
                            {person.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button disabled={busy}>Agregar al espacio</button>
                  </form>
                )}
                <form
                  onChange={changed}
                  onSubmit={(event) => void add(event, true)}
                >
                  <label>
                    Participante sin acceso
                    <input
                      name="guest"
                      required
                      maxLength={100}
                      placeholder="Nombre"
                      autoComplete="off"
                    />
                  </label>
                  <button disabled={busy}>Agregar participante</button>
                </form>
              </>
            )}
          </div>
        </ExpenseWindow>
      )}
    </>
  );
}
