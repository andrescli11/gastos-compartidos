"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { HouseIcon, PlusIcon } from "@phosphor-icons/react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { SessionContext } from "@/server/access-repository";
import { TripNavigation, useNavigationGuards } from "./trip-navigation";
import ImportWorkspace from "./import-workspace";
import ExpenseWindow from "./expense-window";
import AccountControls from "./account-controls";
import { SpaceImage } from "./space-image";
import PinLogin from "./pin-login";
import { recoverPending } from "@/domain/pending-operation";

export default function TripShell({
  children,
  spaceId,
  spaceName,
  spaceImage,
  personal = false,
  home,
  imageControl,
  peopleControl,
}: {
  children: ReactNode;
  spaceId?: string;
  spaceName?: string;
  spaceImage?: string | null;
  personal?: boolean;
  /** The Personal space that lists this shared expense: the page is only its balances. */
  home?: string;
  /** Shown over the space image to whoever may change it. */
  imageControl?: ReactNode;
  /** Shown beside the name: who is in the space. */
  peopleControl?: (page: {
    canLeave: () => boolean;
    /** Reads the open view again. */
    refresh: () => void;
  }) => ReactNode;
}) {
  const pathname = usePathname();
  /** Personal has no payments. */
  const listName = personal ? "Gastos" : "Movimientos";
  const title = spaceName ?? "Adiós Yacolino";
  const expensesPath = spaceId ? `/espacios/${spaceId}` : "/gastos";
  const paymentsPath = spaceId ? `/espacios/${spaceId}/pagos` : "/pagos";
  const entryPath = spaceId ? `/espacios/${spaceId}/nuevo` : "/gastos/nuevo";
  const pendingScope = spaceId ? (`imports:${spaceId}` as const) : "imports";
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
  const entryTrigger = useRef<HTMLButtonElement>(null);
  const { register, canLeave } = useNavigationGuards();
  const expire = useCallback(() => {
    setSession(null);
    setEntryOpen(false);
    setUnauthorized(true);
    setError("La sesión terminó. Vuelve a ingresar con tu PIN.");
  }, []);
  const navigation = useMemo(
    () => ({
      revision,
      register,
      expire,
      refresh: () => setRevision((value) => value + 1),
    }),
    [revision, register, expire],
  );
  useEffect(() => {
    let active = true;
    void fetch("/api/session", {
      ...(spaceId ? { headers: { "X-Space-Id": spaceId } } : {}),
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) {
          if (response.status === 401) {
            if (active) setUnauthorized(true);
            return;
          }
          // Accounts outside the trip have no default ledger; their home lists theirs.
          if (response.status === 403 && !spaceId) {
            window.location.replace("/");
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
            pendingScope,
          );
          if (active && pending && window.location.pathname !== entryPath)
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
  }, [entryPath, pendingScope, spaceId]);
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
  function closeEntry() {
    setEntryOpen(false);
    requestAnimationFrame(() => entryTrigger.current?.focus());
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
  const entryRoute = pathname === entryPath;
  return (
    <TripNavigation.Provider value={navigation}>
      <div className="trip-shell">
        <header className="trip-header">
          <div className="trip-header-inner">
            <nav className="trip-trail" aria-label="Ruta">
              <ol>
                <li>
                  <Link
                    href="/"
                    onNavigate={(event) => {
                      if (!canLeave()) event.preventDefault();
                    }}
                  >
                    <HouseIcon size={18} aria-hidden="true" /> Inicio
                  </Link>
                </li>
                {home ? (
                  <li>
                    <Link
                      href={`/espacios/${home}`}
                      onNavigate={(event) => {
                        if (!canLeave()) event.preventDefault();
                      }}
                    >
                      Personal
                    </Link>
                  </li>
                ) : null}
                <li className="trip-trail-space">{title}</li>
                <li aria-current="page">
                  {pathname === paymentsPath ? "Saldos" : listName}
                </li>
              </ol>
            </nav>
            <div className="trip-brand">
              <div className="trip-logo-box">
                <SpaceImage
                  space={
                    spaceId
                      ? { id: spaceId, name: title, image: spaceImage }
                      : undefined
                  }
                  className="trip-logo"
                />
                {imageControl}
              </div>
              <div className="trip-name">
                <h1>{title}</h1>
                {peopleControl?.({
                  canLeave,
                  refresh: () => setRevision((value) => value + 1),
                })}
              </div>
            </div>
            <AccountControls
              name={name}
              admin={session.role === "admin"}
              busy={loggingOut}
              canLeave={canLeave}
              onLogout={() => void logout()}
            />
            {home ? null : (
              <div className="trip-actions">
                <nav
                  className="trip-view-selector"
                  aria-label="Vistas del espacio"
                >
                  {!personal && (
                    <Link
                      href={paymentsPath}
                      aria-current={
                        pathname === paymentsPath ? "page" : undefined
                      }
                      onNavigate={(event) => {
                        if (!canLeave()) event.preventDefault();
                      }}
                    >
                      Saldos
                    </Link>
                  )}
                  <Link
                    href={expensesPath}
                    aria-current={
                      pathname === expensesPath || pathname === entryPath
                        ? "page"
                        : undefined
                    }
                    onNavigate={(event) => {
                      if (!canLeave()) event.preventDefault();
                    }}
                  >
                    {listName}
                  </Link>
                </nav>
                <button
                  ref={entryTrigger}
                  className="trip-add-expense"
                  disabled={entryRoute || loggingOut}
                  onClick={() => {
                    if (!canLeave()) return;
                    setMessage("");
                    setEntryOpen(true);
                  }}
                >
                  <PlusIcon size={19} weight="bold" aria-hidden="true" />{" "}
                  Ingresar gasto
                </button>
              </div>
            )}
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
        {entryOpen ? (
          <ExpenseWindow title="expense-entry-title" wide>
            <ImportWorkspace
              spaceId={spaceId}
              spaceName={title}
              personal={personal}
              onClose={closeEntry}
              onSaved={() => {
                closeEntry();
                setMessage("Gastos guardados.");
                setRevision((value) => value + 1);
              }}
            />
          </ExpenseWindow>
        ) : null}
        {children}
      </div>
    </TripNavigation.Provider>
  );
}
