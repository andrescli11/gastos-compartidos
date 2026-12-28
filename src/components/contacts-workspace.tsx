"use client";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { showPhone } from "@/domain/users";
import PhoneField from "./phone-field";
import { message, usersApi, UsersError } from "./users-client";
import type { Contact } from "./users-types";
import { PersonalLink, UsersWindow } from "./users-window";
import styles from "./users.module.css";

const path = "/api/contacts";
const states = {
  linked: "Vinculado",
  invited: "Invitado",
  none: "Sin usuario",
};
const plain = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export const matches = (
  search: string,
  person: { name: string; phone?: string | null },
) => {
  const digits = search.replace(/\D/g, "");
  return (
    plain(person.name).includes(plain(search.trim())) ||
    (digits.length > 2 && !!person.phone?.includes(digits))
  );
};
function subtitle(contact: Contact) {
  const parts = [
    contact.phone
      ? showPhone(contact.phone)
      : contact.own
        ? "Sin celular"
        : "Comparte un espacio contigo",
  ];
  if (contact.state === "invited" && contact.expiresAt) {
    const days = Math.max(
      1,
      Math.ceil((Date.parse(contact.expiresAt) - Date.now()) / 86400000),
    );
    parts.push(`vence en ${days === 1 ? "1 día" : `${days} días`}`);
  }
  return parts.join(" · ");
}

type Panel =
  | { kind: "edit"; id: string; contact?: Contact }
  | { kind: "link"; token: string; name: string; phone: string | null };

export default function ContactsWorkspace() {
  const [contacts, setContacts] = useState<Contact[] | null>(null);
  const [csrf, setCsrf] = useState("");
  const [search, setSearch] = useState("");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const invite = useRef(false);

  const load = useCallback(async () => {
    try {
      const data = await usersApi<{ contacts: Contact[]; csrfToken: string }>(
        path,
      );
      setContacts(data.contacts);
      setCsrf(data.csrfToken);
    } catch (cause) {
      if (cause instanceof UsersError && cause.status === 401)
        window.location.replace("/entrar");
      else setError(message(cause));
    }
  }, []);
  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  function open(contact?: Contact) {
    setError("");
    setNotice("");
    setRemoving(false);
    setPanel({
      kind: "edit",
      // The same one on a retry, so the contact is never repeated.
      id: contact?.id ?? crypto.randomUUID(),
      contact,
    });
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || panel?.kind !== "edit") return;
    const inviting = invite.current;
    invite.current = false;
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get("name")).trim();
    const phone = String(fields.get("phone")).trim() || null;
    setBusy(true);
    setError("");
    try {
      await usersApi(
        path,
        { operation: "save", id: panel.id, name, phone },
        csrf,
      );
      if (inviting) {
        const { token } = await usersApi<{ token: string }>(
          path,
          { operation: "invite", id: panel.id },
          csrf,
        );
        const saved = (
          await usersApi<{ contacts: Contact[] }>(path)
        ).contacts.find((contact) => contact.id === panel.id);
        setPanel({ kind: "link", token, name, phone: saved?.phone ?? null });
      } else {
        setPanel(null);
        setNotice("Contacto guardado.");
      }
      await load();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }
  async function remove(contact: Contact) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await usersApi(path, { operation: "remove", id: contact.id }, csrf);
      setPanel(null);
      setNotice(`${contact.name} ya no está en tus contactos.`);
      await load();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }
  const shown = (contacts ?? []).filter((contact) => matches(search, contact));
  const editing = panel?.kind === "edit" ? panel.contact : undefined;
  const problem = error ? (
    <p role="alert" className="error">
      {error}
    </p>
  ) : null;
  return (
    <main className={styles.page}>
      <nav aria-label="Ubicación" className={styles.crumbs}>
        <Link href="/">Inicio</Link> <span aria-hidden="true">›</span>{" "}
        <span aria-current="page">Contactos</span>
      </nav>
      <div className={styles.head}>
        <h1>Contactos</h1>
        <input
          type="search"
          aria-label="Buscar por nombre o celular"
          placeholder="Buscar por nombre o celular"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <button type="button" disabled={!contacts} onClick={() => open()}>
          + Agregar contacto
        </button>
      </div>
      {panel ? null : problem}
      {notice ? <p role="status">{notice}</p> : null}
      {!contacts && !error ? <p role="status">Cargando contactos…</p> : null}
      {contacts ? (
        <>
          {shown.length ? (
            <ul className={styles.list}>
              {shown.map((contact) => (
                <li key={contact.id}>
                  <button
                    type="button"
                    className={styles.row}
                    onClick={() => open(contact)}
                  >
                    <span className={styles.avatar} aria-hidden="true">
                      {contact.name.trim().charAt(0).toUpperCase()}
                    </span>
                    <span>
                      <strong>{contact.name}</strong>
                      <small>{subtitle(contact)}</small>
                    </span>
                    <span className={styles.tag} data-state={contact.state}>
                      {states[contact.state]}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>
              {search
                ? "Ningún contacto coincide con la búsqueda."
                : "Todavía no tienes contactos. Agrega a las personas con quienes compartes gastos."}
            </p>
          )}
          <p className={styles.note}>
            Solo tú ves tus contactos y los celulares que guardaste.
          </p>
        </>
      ) : null}
      {panel?.kind === "edit" ? (
        <UsersWindow
          title={editing ? editing.name : "Agregar contacto"}
          busy={busy}
          onClose={() => {
            setPanel(null);
            setError("");
          }}
        >
          {problem}
          <form className={styles.form} onSubmit={(event) => void save(event)}>
            <div className={styles.field}>
              <label htmlFor="contact-name">Nombre y apellido</label>
              <input
                id="contact-name"
                name="name"
                required
                maxLength={100}
                autoComplete="off"
                defaultValue={editing?.name}
              />
            </div>
            <PhoneField
              defaultValue={editing?.phone}
              help="Sirve para invitar a esta persona y no repetir contactos. Puedes agregarlo después."
            />
            <button disabled={busy}>{busy ? "Guardando…" : "Guardar"}</button>
            {editing?.state === "linked" ? null : (
              <>
                <button
                  className={styles.secondary}
                  disabled={busy}
                  onClick={() => {
                    invite.current = true;
                  }}
                >
                  {editing?.state === "invited"
                    ? "Guardar y crear otro enlace"
                    : "Guardar e invitar"}
                </button>
                <p className={styles.note}>
                  <strong>Al invitar</strong> se crea un enlace personal que
                  vence en 7 días. Lo envías por WhatsApp o donde prefieras.
                  {editing?.state === "invited"
                    ? " El enlace anterior deja de servir."
                    : ""}
                </p>
              </>
            )}
          </form>
          {editing?.own ? (
            removing ? (
              <div className={styles.note}>
                <p>
                  Se quitará de tu lista. Sus gastos y saldos no cambian
                  {editing.state === "invited"
                    ? ", y su invitación deja de servir"
                    : ""}
                  .
                </p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void remove(editing)}
                >
                  Quitar a {editing.name}
                </button>{" "}
                <button
                  type="button"
                  className={styles.link}
                  onClick={() => setRemoving(false)}
                >
                  Cancelar
                </button>
              </div>
            ) : (
              <button
                type="button"
                className={styles.link}
                onClick={() => setRemoving(true)}
              >
                Quitar de mis contactos
              </button>
            )
          ) : null}
        </UsersWindow>
      ) : null}
      {panel?.kind === "link" ? (
        <UsersWindow
          title={`Invitar a ${panel.name}`}
          onClose={() => setPanel(null)}
        >
          <PersonalLink {...panel} kind="contact" />
        </UsersWindow>
      ) : null}
    </main>
  );
}
