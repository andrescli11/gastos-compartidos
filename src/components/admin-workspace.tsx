"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { currentMonth } from "./space-client";
import { spaceApi, spaceCommand, SpaceError } from "./spaces-home";

type Access = { dashboard: { admin: boolean }; csrfToken: string };

export default function AdminWorkspace() {
  const [csrf, setCsrf] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  // An unchanged retry keeps its key, so an unknown result cannot duplicate a user.
  const requestKey = useRef<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void spaceApi<Access>("?month=" + currentMonth(), {
      signal: controller.signal,
    })
      .then(({ dashboard, csrfToken }) => {
        if (dashboard.admin) setCsrf(csrfToken);
        else setError("Solo el administrador puede abrir esta sección.");
      })
      .catch((cause) => {
        if (controller.signal.aborted) return;
        if (cause instanceof SpaceError && cause.status === 401)
          window.location.replace("/entrar");
        else setError("No se pudo abrir la administración. Recarga la página.");
      });
    return () => controller.abort();
  }, []);

  async function createUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const key = (requestKey.current ??= crypto.randomUUID());
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await spaceCommand(csrf, key, {
        operation: "account",
        name: fields.get("name"),
        pin: fields.get("pin"),
      });
      requestKey.current = null;
      form.reset();
      setMessage("Usuario creado.");
    } catch (cause) {
      setError(
        cause instanceof SpaceError
          ? cause.message
          : "No se pudo comprobar el resultado. Reintenta sin cambiar los datos.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <header className="payment-header">
        <Link href="/">← Mis gastos</Link>
        <h1>Administración</h1>
      </header>
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
      {!csrf && !error ? <p role="status">Cargando administración…</p> : null}
      {csrf ? (
        <>
          <section className="notice" aria-labelledby="admin-user">
            <h2 id="admin-user">Crear usuario</h2>
            <form
              className="admin-user-form"
              onChange={() => {
                requestKey.current = null;
              }}
              onSubmit={(event) => void createUser(event)}
            >
              <label>
                Nombre{" "}
                <input
                  name="name"
                  required
                  maxLength={100}
                  autoComplete="off"
                />
              </label>
              <label>
                PIN de tres dígitos{" "}
                <input
                  name="pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  pattern="[0-9]{3}"
                  required
                  maxLength={3}
                />
              </label>
              <button disabled={busy}>
                {busy ? "Creando…" : "Crear usuario"}
              </button>
            </form>
          </section>
          <section className="notice" aria-labelledby="admin-access">
            <h2 id="admin-access">Accesos</h2>
            <p>Cambia, desactiva o descarga los PIN vigentes.</p>
            <Link href="/administrar/pines">Gestionar PIN</Link>
          </section>
          <section className="notice" aria-labelledby="admin-settlement">
            <h2 id="admin-settlement">Adiós Yacolino</h2>
            <p>
              Define el modo de liquidación y el tipo de cambio del espacio.
            </p>
            <Link href="/administrar/liquidacion">Configurar liquidación</Link>
          </section>
        </>
      ) : null}
    </main>
  );
}
