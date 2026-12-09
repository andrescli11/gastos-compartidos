"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { GearSixIcon, PowerIcon, PlusIcon } from "@phosphor-icons/react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { SessionContext } from "@/server/access-repository";
import { TripNavigation } from "./trip-navigation";
import ImportWorkspace from "./import-workspace";
import PinLogin from "./pin-login";
import { recoverPending } from "@/domain/pending-operation";

export default function TripShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [session, setSession] = useState<
    (SessionContext & { csrfToken: string }) | null
  >(null);
  const [loading, setLoading] = useState(true);
  const [unauthorized, setUnauthorized] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [entryOpen, setEntryOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const [loggingOut, setLoggingOut] = useState(false);
  const guards = useRef(new Set<() => boolean>());
  const entryTrigger = useRef<HTMLButtonElement>(null);
  const register = useCallback((guard: () => boolean) => {
    guards.current.add(guard);
    return () => {
      guards.current.delete(guard);
    };
  }, []);
  const expire = useCallback(() => {
    setSession(null);
    setEntryOpen(false);
    setUnauthorized(true);
    setError(
      "La sesión terminó. Vuelve a ingresar con tu PIN o enlace privado.",
    );
  }, []);
  const navigation = useMemo(
    () => ({ revision, register, expire }),
    [revision, register, expire],
  );
  useEffect(() => {
    let active = true;
    void fetch("/api/session", {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) {
          if (response.status === 401) {
            if (active) setUnauthorized(true);
            return;
          }
          throw new Error(
            "No se pudo cargar tu sesión. Recarga la página para reintentar.",
          );
        }
        const data = await response.json();
        if (active) {
          setSession(data);
          const pending = await recoverPending(
            data.csrfToken,
            sessionStorage,
            "imports",
          );
          if (active && pending && window.location.pathname !== "/gastos/nuevo")
            setEntryOpen(true);
        }
      })
      .catch(() => {
        if (active)
          setError(
            "No se pudo cargar tu sesión. Recarga la página para reintentar.",
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  const canLeave = () => [...guards.current].every((guard) => guard());
  async function logout() {
    if (!session || loggingOut || !canLeave()) return;
    setLoggingOut(true);
    setError("");
    try {
      const response = await fetch("/api/access/logout", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "X-CSRF-Token": session.csrfToken },
      });
      if (response.ok || response.status === 401) window.location.replace("/");
      else throw new Error();
    } catch {
      setError("No se pudo cerrar sesión. Inténtalo de nuevo.");
      setLoggingOut(false);
    }
  }
  if (loading)
    return (
      <main>
        <p role="status">Cargando tu sesión…</p>
      </main>
    );
  if (unauthorized)
    return (
      <>
        {error ? (
          <p role="alert" className="error session-expired">
            {error}
          </p>
        ) : null}
        <PinLogin />
      </>
    );
  if (!session)
    return (
      <main>
        <p role="alert">{error}</p>
      </main>
    );
  const name =
    session.role === "admin"
      ? "Administrador"
      : session.participants.find((p) => p.id === session.participantId)
          ?.displayName;
  const entryRoute = pathname === "/gastos/nuevo";
  return (
    <TripNavigation.Provider value={navigation}>
      <div className="trip-shell">
        <header className="trip-header">
          <div className="trip-header-inner">
            <Link
              href="/pagos"
              className="trip-brand"
              aria-label="Inicio"
              onNavigate={(event) => {
                if (!canLeave()) event.preventDefault();
              }}
            >
              <Image
                src="/images/yacolino.png"
                alt=""
                width={72}
                height={72}
                className="trip-logo"
                priority
              />
              <h1>Adiós Yacolino</h1>
            </Link>
            <div className="trip-account">
              <span className="trip-account-name" title={name}>
                {name}
              </span>
              {session.role === "admin" ? (
                <Link
                  href="/administrar"
                  className="trip-icon"
                  aria-label="Administración"
                  title="Administración"
                  onNavigate={(event) => {
                    if (!canLeave()) event.preventDefault();
                  }}
                >
                  <GearSixIcon size={25} weight="regular" aria-hidden="true" />
                </Link>
              ) : null}
              <button
                className="trip-icon"
                aria-label="Cerrar sesión"
                title="Cerrar sesión"
                disabled={loggingOut}
                onClick={() => void logout()}
              >
                <PowerIcon size={25} weight="regular" aria-hidden="true" />
              </button>
            </div>
            <div className="trip-actions">
              <nav className="trip-view-selector" aria-label="Vistas del viaje">
                <Link
                  href="/pagos"
                  aria-current={pathname === "/pagos" ? "page" : undefined}
                  onNavigate={(event) => {
                    if (!canLeave()) event.preventDefault();
                  }}
                >
                  Saldos
                </Link>
                <Link
                  href="/gastos"
                  aria-current={
                    pathname.startsWith("/gastos") ? "page" : undefined
                  }
                  onNavigate={(event) => {
                    if (!canLeave()) event.preventDefault();
                  }}
                >
                  Gastos
                </Link>
              </nav>
              <button
                ref={entryTrigger}
                className="trip-add-expense"
                disabled={entryRoute || loggingOut}
                onClick={() => {
                  if (canLeave()) setEntryOpen(true);
                }}
              >
                <PlusIcon size={19} weight="bold" aria-hidden="true" /> Ingresar
                gastos
              </button>
            </div>
          </div>
        </header>
        {error ? (
          <p className="error trip-shell-error" role="alert">
            {error}
          </p>
        ) : null}
        {message ? (
          <p className="notice trip-shell-message" role="status">
            {message}
          </p>
        ) : null}
        {children}
        {entryOpen ? (
          <ImportWorkspace
            modal
            returnFocusRef={entryTrigger}
            onClose={() => setEntryOpen(false)}
            onSaved={() => {
              setEntryOpen(false);
              setMessage("Gastos guardados.");
              setRevision((value) => value + 1);
            }}
          />
        ) : null}
      </div>
    </TripNavigation.Provider>
  );
}
