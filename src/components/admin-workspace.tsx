"use client";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { proposedUsername, showPhone } from "@/domain/users";
import { UsernameField } from "./invitation-page";
import PhoneField from "./phone-field";
import { message, usersApi, UsersError } from "./users-client";
import type { User } from "./users-types";
import { PersonalLink, UsersWindow } from "./users-window";
import styles from "./users.module.css";

const path = "/api/users";
type Panel =
  | { kind: "create"; id: string }
  | { kind: "created"; name: string; username: string }
  | { kind: "edit"; user: User }
  | { kind: "link"; user: User; token: string };

function status(user: User) {
  if (!user.active) return { label: "Desactivado", state: "none" };
  if (user.pending) return { label: "Falta elegir su PIN", state: "invited" };
  return { label: "Activo", state: "linked" };
}

export default function AdminWorkspace() {
  const [users, setUsers] = useState<User[] | null>(null);
  const [csrf, setCsrf] = useState("");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [username, setUsername] = useState("");
  const [edited, setEdited] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await usersApi<{ users: User[]; csrfToken: string }>(path);
      setUsers(data.users);
      setCsrf(data.csrfToken);
    } catch (cause) {
      if (cause instanceof UsersError && cause.status === 401)
        window.location.replace("/entrar");
      else
        setError(
          cause instanceof UsersError && cause.status === 403
            ? "Solo el administrador puede abrir esta sección."
            : "No se pudo abrir la administración. Recarga la página.",
        );
    }
  }, []);
  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  function open(value: Panel, name = "") {
    setError("");
    setNotice("");
    setDisabling(false);
    setEdited(false);
    setUsername(name);
    setPanel(value);
  }
  /** One write at a time; the list comes back updated. */
  async function run(
    command: object,
    done: (result: { token: string }) => void,
  ) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      done(await usersApi<{ token: string }>(path, command, csrf));
      await load();
    } catch (cause) {
      if (
        cause instanceof UsersError &&
        typeof cause.data.suggestion === "string"
      ) {
        setEdited(true);
        setUsername(cause.data.suggestion);
      }
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const phone = String(fields.get("phone")).trim() || null;
    const chosen = username.trim().toLowerCase();
    if (panel?.kind === "create") {
      const name = String(fields.get("name")).trim();
      void run(
        { operation: "create", id: panel.id, name, username: chosen, phone },
        () => setPanel({ kind: "created", name, username: chosen }),
      );
    } else if (panel?.kind === "edit")
      void run(
        { operation: "edit", id: panel.user.id, username: chosen, phone },
        () => {
          setPanel(null);
          setNotice("Usuario actualizado.");
        },
      );
  }
  const problem = error ? (
    <p role="alert" className="error">
      {error}
    </p>
  ) : null;
  const close = () => {
    setPanel(null);
    setError("");
  };
  const target = panel?.kind === "edit" ? panel.user : null;
  return (
    <main className={styles.page}>
      <nav aria-label="Ubicación" className={styles.crumbs}>
        <Link href="/">Inicio</Link> <span aria-hidden="true">›</span>{" "}
        <span aria-current="page">Administración</span>
      </nav>
      <div className={styles.head}>
        <h1>Administración</h1>
        {users ? (
          <button
            type="button"
            onClick={() => open({ kind: "create", id: crypto.randomUUID() })}
          >
            + Crear usuario
          </button>
        ) : null}
      </div>
      {panel ? null : problem}
      {notice ? <p role="status">{notice}</p> : null}
      {!users && !error ? <p role="status">Cargando administración…</p> : null}
      {users ? (
        <>
          <section aria-labelledby="admin-users">
            <h2 id="admin-users">Usuarios</h2>
            <ul className={styles.list}>
              {users.map((user) => {
                const { label, state } = status(user);
                return (
                  <li key={user.id}>
                    <button
                      type="button"
                      className={styles.row}
                      onClick={() =>
                        open({ kind: "edit", user }, user.username ?? "")
                      }
                    >
                      <span className={styles.avatar} aria-hidden="true">
                        {user.name.trim().charAt(0).toUpperCase()}
                      </span>
                      <span>
                        <strong>
                          {user.name}
                          {user.admin ? " · Administrador" : ""}
                        </strong>
                        <small>
                          {user.username} ·{" "}
                          {user.phone ? showPhone(user.phone) : "Sin celular"}
                        </small>
                      </span>
                      <span className={styles.tag} data-state={state}>
                        {label}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
          <section aria-labelledby="admin-settlement">
            <h2 id="admin-settlement">Adiós Yacolino</h2>
            <p>
              Define el modo de liquidación y el tipo de cambio del espacio.
            </p>
            <Link href="/administrar/liquidacion">Configurar liquidación</Link>
          </section>
        </>
      ) : null}
      {panel?.kind === "create" ? (
        <UsersWindow title="Crear usuario" busy={busy} onClose={close}>
          {problem}
          <form className={styles.form} onSubmit={submit}>
            <div className={styles.field}>
              <label htmlFor="user-name">Nombre y apellido</label>
              <input
                id="user-name"
                name="name"
                required
                maxLength={100}
                autoComplete="off"
                onChange={(event) => {
                  if (!edited)
                    setUsername(proposedUsername(event.target.value));
                }}
              />
            </div>
            <PhoneField required />
            <UsernameField
              value={username}
              onChange={(value) => {
                setEdited(true);
                setUsername(value);
              }}
            />
            <p className={styles.note}>
              <strong>PIN inicial:</strong> los 6 últimos dígitos de su celular.
              Vale solo para el primer ingreso, durante 3 días; ahí elegirá el
              suyo.
            </p>
            <button disabled={busy}>
              {busy ? "Creando…" : "Crear usuario"}
            </button>
          </form>
        </UsersWindow>
      ) : null}
      {panel?.kind === "created" ? (
        <UsersWindow title="Usuario creado" onClose={close}>
          <p role="status">
            {panel.name} ya puede entrar con su usuario{" "}
            <strong>{panel.username}</strong> o su celular. Su PIN inicial son
            los 6 últimos dígitos de su celular y vale 3 días.
          </p>
        </UsersWindow>
      ) : null}
      {target ? (
        <UsersWindow title={target.name} busy={busy} onClose={close}>
          {problem}
          <form className={styles.form} onSubmit={submit}>
            <UsernameField value={username} onChange={setUsername} />
            <PhoneField
              defaultValue={target.phone}
              required={!!target.phone}
              help="Sirve para entrar en lugar del usuario."
            />
            <button disabled={busy}>
              {busy ? "Guardando…" : "Guardar cambios"}
            </button>
          </form>
          <h3>Acceso</h3>
          <p>
            {target.active
              ? "Si olvidó su PIN, crea un enlace para que elija uno nuevo."
              : "Está desactivado. Con un enlace nuevo vuelve a entrar y elige su PIN."}
          </p>
          <button
            type="button"
            className={styles.secondary}
            disabled={busy}
            onClick={() =>
              void run({ operation: "link", id: target.id }, ({ token }) =>
                setPanel({ kind: "link", user: target, token }),
              )
            }
          >
            Crear enlace para un PIN nuevo
          </button>
          {target.own || !target.active ? null : disabling ? (
            <div className={styles.note}>
              <p>
                {target.name} no podrá entrar y se cerrarán sus sesiones. Sus
                gastos no cambian.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void run({ operation: "disable", id: target.id }, () => {
                    setPanel(null);
                    setNotice(`${target.name} ya no puede entrar.`);
                  })
                }
              >
                Desactivar a {target.name}
              </button>{" "}
              <button
                type="button"
                className={styles.link}
                onClick={() => setDisabling(false)}
              >
                Cancelar
              </button>
            </div>
          ) : (
            <p>
              <button
                type="button"
                className={styles.link}
                onClick={() => setDisabling(true)}
              >
                Desactivar usuario
              </button>
            </p>
          )}
        </UsersWindow>
      ) : null}
      {panel?.kind === "link" ? (
        <UsersWindow title={`PIN de ${panel.user.name}`} onClose={close}>
          <PersonalLink
            token={panel.token}
            name={panel.user.name}
            phone={panel.user.phone}
            kind="pin"
          />
        </UsersWindow>
      ) : null}
    </main>
  );
}
