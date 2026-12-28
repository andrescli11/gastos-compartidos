"use client";

import { UserPlusIcon, UsersIcon, XIcon } from "@phosphor-icons/react";
import { useRef, useState, type FormEvent } from "react";
import ExpenseWindow from "./expense-window";
import { unnamed } from "./loose-people";
import { spaceApi, spaceCommand, type SpaceRole } from "./spaces-home";

type Person = {
  id: string;
  name: string;
  member: boolean;
  guest: boolean;
  /** Null for whoever is not in the space. */
  role: SpaceRole | null;
};
const roles = { creator: "Creador", organizer: "Organizador" };

/** Beside the name of the space: who is in it and, for some, managing them. */
export function SpacePeople({
  space,
  role,
  csrf,
  canLeave,
  refresh,
}: {
  space: string;
  role: SpaceRole;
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
  const manages = role !== "participant";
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
  async function setOrganizer(person: Person) {
    if (busy) return;
    const organizer = person.role !== "organizer";
    setBusy(true);
    setNotice("");
    setError("");
    try {
      await spaceCommand(csrf, crypto.randomUUID(), {
        operation: "organizer",
        space,
        person: person.id,
        organizer,
      });
      setNotice(
        organizer
          ? `${person.name} ahora es organizador.`
          : `${person.name} ya no es organizador.`,
      );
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
        title={manages ? "Ver y agregar participantes" : "Ver participantes"}
        aria-haspopup="dialog"
        onClick={() => void show()}
      >
        {manages ? (
          <UserPlusIcon size={26} aria-hidden="true" />
        ) : (
          <UsersIcon size={26} aria-hidden="true" />
        )}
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
                        <span>
                          {person.name}
                          {person.role && person.role !== "participant" ? (
                            <small className="space-role">
                              {roles[person.role]}
                            </small>
                          ) : null}
                        </span>
                        {person.guest ? (
                          <small>Sin acceso</small>
                        ) : role === "creator" && person.role !== "creator" ? (
                          <button
                            type="button"
                            // Kept enabled so that the focus is not lost.
                            aria-disabled={busy}
                            aria-label={`${person.role === "organizer" ? "Quitar organizador" : "Hacer organizador"}: ${person.name}`}
                            onClick={() => void setOrganizer(person)}
                          >
                            {person.role === "organizer"
                              ? "Quitar organizador"
                              : "Hacer organizador"}
                          </button>
                        ) : null}
                      </li>
                    ))}
                </ul>
                {role === "creator" &&
                  people.some(
                    (person) =>
                      person.member &&
                      !person.guest &&
                      person.role !== "creator",
                  ) && (
                    <p className="space-people-help">
                      Un organizador puede agregar personas, cambiar la imagen y
                      registrar gastos de quienes agregó sin acceso.
                    </p>
                  )}
                {manages && (
                  <>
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
              </>
            )}
          </div>
        </ExpenseWindow>
      )}
    </>
  );
}
