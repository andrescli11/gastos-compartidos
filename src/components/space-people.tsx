"use client";

import { UserPlusIcon, UsersIcon, XIcon } from "@phosphor-icons/react";
import Link from "next/link";
import { useRef, useState } from "react";
import ContactPicker from "./contact-picker";
import ExpenseWindow from "./expense-window";
import { unnamed } from "./loose-people";
import { spaceApi, spaceCommand } from "./space-client";
import type { SpaceRole } from "./spaces-home";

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
  const [chosen, setChosen] = useState<string[]>([]);

  async function load() {
    setPeople((await spaceApi<{ people: Person[] }>("?space=" + space)).people);
  }
  async function show() {
    if (!canLeave()) return;
    added.current = false;
    setChosen([]);
    setOpen(true);
    setNotice("");
    setError("");
    try {
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    }
  }
  async function add() {
    if (busy || !chosen.length) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      await spaceCommand(csrf, crypto.randomUUID(), {
        operation: "members",
        space,
        people: chosen,
      });
      added.current = true;
      setNotice(
        chosen.length === 1
          ? "Participante agregado."
          : "Participantes agregados.",
      );
      setChosen([]);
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
                // Once saved, only the list is being read again.
                disabled={busy && !notice}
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
                    <ContactPicker
                      legend="Elige de tus contactos"
                      contacts={available}
                      chosen={chosen}
                      csrf={csrf}
                      disabled={busy}
                      onChoose={setChosen}
                      onAdded={(contact) => {
                        setPeople((current) => [
                          {
                            ...contact,
                            member: false,
                            guest: true,
                            role: null,
                          },
                          ...(current ?? []),
                        ]);
                        setChosen((current) => [...current, contact.id]);
                      }}
                    />
                    <button
                      type="button"
                      className="space-people-add"
                      disabled={busy || !chosen.length}
                      onClick={() => void add()}
                    >
                      Agregar al espacio
                    </button>
                    {people.some((person) => person.member && person.guest) && (
                      <p className="space-people-help">
                        Quien está «Sin acceso» puede tener su propio usuario:{" "}
                        <Link
                          href="/contactos"
                          onNavigate={(event) => {
                            if (!canLeave()) event.preventDefault();
                          }}
                        >
                          invítalo desde Contactos
                        </Link>
                        .
                      </p>
                    )}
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
