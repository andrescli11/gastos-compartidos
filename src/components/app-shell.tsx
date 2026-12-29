"use client";

import { PlusIcon } from "@phosphor-icons/react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { recoverPending } from "@/domain/pending-operation";
import AccountControls from "./account-controls";
import ExpenseWindow from "./expense-window";
import ImportWorkspace, { type EntryCarry } from "./import-workspace";
import { currentMonth, spaceApi } from "./space-client";
import type { Space } from "./spaces-home";
import { TripNavigation, useNavigationGuards } from "./trip-navigation";
import styles from "./spaces-home.module.css";

type Account = {
  dashboard: { displayName: string; admin: boolean; spaces: Space[] };
  csrfToken: string;
};

/** The header of every page outside a space, with what it opens. */
export default function AppShell(props: {
  /** As wide as the tables of expenses. */
  wide?: boolean;
  /** Only where expenses are seen: the other pages have their own action. */
  canAdd?: boolean;
  children: ReactNode;
}) {
  const guards = useNavigationGuards();
  const [account, setAccount] = useState<Account | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void spaceApi<Account>("?month=" + currentMonth(), {
      signal: controller.signal,
    })
      .then(setAccount)
      // The page tells what happened: it reads with the same session.
      .catch(() => {});
    return () => controller.abort();
  }, []);
  return <AppFrame {...props} account={account} guards={guards} />;
}

/** For the home, which already reads the account. */
export function AppFrame({
  account,
  guards,
  home = false,
  wide = false,
  canAdd = false,
  onOpen,
  onSaved,
  children,
}: {
  account: Account | null;
  guards: ReturnType<typeof useNavigationGuards>;
  home?: boolean;
  wide?: boolean;
  canAdd?: boolean;
  onOpen?: () => void;
  /** Tells that it was saved, instead of the notice under the header. */
  onSaved?: () => void;
  children: ReactNode;
}) {
  const { register, canLeave } = guards;
  const [entry, setEntry] = useState<{
    space: string;
    carry?: EntryCarry;
  } | null>(null);
  const [revision, setRevision] = useState(0);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [leaving, setLeaving] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const navigation = useMemo(
    () => ({
      revision,
      register,
      expire: () => window.location.replace("/entrar"),
    }),
    [revision, register],
  );
  useEffect(() => {
    if (!account || !canAdd) return;
    let active = true;
    // A confirmation interrupted here is checked again after reloading.
    void (async () => {
      for (const space of account.dashboard.spaces)
        if (
          await recoverPending(
            account.csrfToken,
            sessionStorage,
            `imports:${space.id}`,
          )
        ) {
          if (active) setEntry((current) => current ?? { space: space.id });
          return;
        }
    })();
    return () => {
      active = false;
    };
  }, [account, canAdd]);
  function close() {
    setEntry(null);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  async function logout() {
    if (!account || leaving || !canLeave()) return;
    setLeaving(true);
    setError("");
    try {
      const response = await fetch("/api/access/logout", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "X-CSRF-Token": account.csrfToken },
      });
      if (!response.ok && response.status !== 401) throw new Error();
      window.location.replace("/entrar");
    } catch {
      setError("No se pudo cerrar la sesión. Inténtalo de nuevo.");
      setLeaving(false);
    }
  }
  const data = account?.dashboard;
  const space = data?.spaces.find(({ id }) => id === entry?.space);
  const listed = useMemo(
    () => (data?.spaces ?? []).filter((item) => !item.loose),
    [data],
  );
  return (
    <TripNavigation.Provider value={navigation}>
      <header
        className={`${styles.page} ${styles.top}${wide ? ` ${styles.topWide}` : ""}`}
      >
        <div className={styles.wrap}>
          {home ? (
            <span className={styles.brand}>Gastos compartidos</span>
          ) : (
            <Link
              href="/"
              className={styles.brand}
              onNavigate={(event) => {
                if (!canLeave()) event.preventDefault();
              }}
            >
              Gastos compartidos
            </Link>
          )}
          {data && (
            <div className={styles.account}>
              <AccountControls
                name={data.displayName}
                admin={data.admin}
                busy={leaving}
                canLeave={canLeave}
                onLogout={() => void logout()}
              />
              {canAdd ? (
                <button
                  ref={trigger}
                  className={`${styles.primary} ${styles.addExpense}`}
                  disabled={!data.spaces.length || leaving}
                  onClick={() => {
                    if (!canLeave()) return;
                    setMessage("");
                    setError("");
                    onOpen?.();
                    // Pinning a shared space does not change where it starts.
                    setEntry({
                      space: (
                        data.spaces.find((item) => item.kind === "personal") ??
                        data.spaces[0]
                      ).id,
                    });
                  }}
                >
                  <PlusIcon size={19} weight="bold" aria-hidden="true" />{" "}
                  Ingresar gasto
                </button>
              ) : null}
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
      {entry && space ? (
        <ExpenseWindow title="expense-entry-title" wide>
          <ImportWorkspace
            key={entry.space}
            spaceId={entry.space}
            spaceName={space.name}
            personal={space.kind === "personal"}
            spaces={listed}
            carry={entry.carry}
            onSpaceChange={(id, carry) => setEntry({ space: id, carry })}
            onClose={close}
            onSaved={() => {
              close();
              setRevision((value) => value + 1);
              if (onSaved) onSaved();
              else setMessage("Gastos guardados.");
            }}
          />
        </ExpenseWindow>
      ) : null}
      {children}
    </TripNavigation.Provider>
  );
}
