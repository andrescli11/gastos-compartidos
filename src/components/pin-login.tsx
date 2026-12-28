"use client";
import { ReceiptIcon } from "@phosphor-icons/react";
import {
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from "react";
import ChoosePin from "./choose-pin";
import PinField from "./pin-field";
import {
  message,
  remember,
  remembered,
  usersApi,
  UsersError,
  type Remembered,
} from "./users-client";
import type { Entered, Invitation } from "./users-types";
import styles from "./users.module.css";

export function AccessPage({ children }: { children: ReactNode }) {
  return (
    <main className={styles.access}>
      {/* Stands in for the logo of the app until there is one. */}
      <span className={styles.logo} aria-hidden="true">
        <ReceiptIcon size={34} />
      </span>
      <h1>Gastos compartidos</h1>
      {children}
    </main>
  );
}
const nothing = () => () => {};
export function RememberMe({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className={styles.check}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        Recordarme en este dispositivo
        <small>La próxima vez solo escribirás tu PIN.</small>
      </span>
    </label>
  );
}

/** Asks for who and PIN, or only the PIN on a remembered device. */
export function LoginForm({ onDone }: { onDone: () => void }) {
  const mounted = useSyncExternalStore(
    nothing,
    () => true,
    () => false,
  );
  const [other, setOther] = useState(false);
  const [login, setLogin] = useState("");
  const [pin, setPin] = useState("");
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [minutes, setMinutes] = useState(0);
  const [change, setChange] = useState<{
    token: string;
    invitation: Invitation;
    keep: boolean;
  } | null>(null);
  const field = useRef<HTMLInputElement>(null);
  if (!mounted) return <p role="status">Cargando…</p>;
  const known: Remembered | null = other ? null : remembered();
  function done(who: Entered, save: boolean) {
    remember(save ? { login: who.username, name: who.name } : null);
    onDone();
  }
  async function enter(value: string) {
    if (busy) return;
    const save = known ? true : keep;
    setBusy(true);
    setError("");
    setMinutes(0);
    try {
      const result = await usersApi<Entered & { change?: string }>(
        "/api/access/pin",
        { login: known?.login ?? login, pin: value },
      );
      if (result.change) {
        const { invitation } = await usersApi<{ invitation: Invitation }>(
          "/api/access/invitation",
          { operation: "view", token: result.change },
        );
        setChange({ token: result.change, invitation, keep: save });
        return;
      }
      done(result, save);
    } catch (cause) {
      const wait =
        cause instanceof UsersError ? cause.data.lockedMinutes : undefined;
      if (typeof wait === "number") setMinutes(wait);
      else setError(message(cause));
      setPin("");
      setBusy(false);
      requestAnimationFrame(() => field.current?.focus());
    }
  }
  if (change)
    return (
      <ChoosePin
        token={change.token}
        invitation={change.invitation}
        initial
        onDone={(who) => done(who, change.keep)}
      />
    );
  const notices = (
    <>
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : null}
      {minutes ? (
        <p role="alert" className="error">
          <strong>Demasiados intentos</strong>
          <br />
          Podrás volver a intentarlo en{" "}
          {minutes === 1 ? "1 minuto" : `${minutes} minutos`}. Si olvidaste tu
          PIN, pide un enlace para crear uno nuevo.
        </p>
      ) : null}
    </>
  );
  const forgotten = (
    <details className={styles.forgotten}>
      <summary>Olvidé mi PIN</summary>
      <p>
        Pide al administrador un enlace para crear uno nuevo. Te lo puede enviar
        por WhatsApp y vale 24 horas.
      </p>
    </details>
  );
  if (known)
    return (
      <form
        className={`${styles.form} ${styles.quick}`}
        onSubmit={(event) => {
          event.preventDefault();
          if (pin.length === 6) void enter(pin);
        }}
      >
        <span className={styles.bigAvatar} aria-hidden="true">
          {known.name.trim().charAt(0).toUpperCase()}
        </span>
        <h2>Hola, {known.name.trim().split(/\s+/)[0]}</h2>
        <p className={styles.muted}>Escribe tu PIN para entrar</p>
        <input
          type="text"
          name="username"
          autoComplete="username"
          value={known.login}
          readOnly
          hidden
        />
        {notices}
        <PinField
          ref={field}
          label="PIN de 6 dígitos"
          hideLabel
          current
          autoFocus
          help={busy ? "Entrando…" : "Entras al completar el sexto dígito."}
          value={pin}
          // Kept enabled so that the keyboard of the phone stays open.
          onChange={(value) => {
            if (busy) return;
            setPin(value);
            if (value.length === 6 && value !== pin) void enter(value);
          }}
        />
        <button
          type="button"
          className={styles.link}
          onClick={() => {
            setOther(true);
            setPin("");
            setError("");
            setMinutes(0);
          }}
        >
          Entrar con otro usuario
        </button>
        <button
          type="button"
          className={styles.link}
          onClick={() => {
            remember(null);
            setOther(true);
            setKeep(false);
            setPin("");
            setError("");
            setMinutes(0);
          }}
        >
          No recordarme en este dispositivo
        </button>
        {forgotten}
      </form>
    );
  return (
    <form
      className={styles.form}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void enter(pin);
      }}
    >
      <h2>Entrar</h2>
      {notices}
      <div className={styles.field}>
        <label htmlFor="login-name">Usuario o celular</label>
        <input
          id="login-name"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={60}
          required
          value={login}
          onChange={(event) => setLogin(event.target.value)}
        />
      </div>
      <PinField
        ref={field}
        label="PIN de 6 dígitos"
        current
        help="Si el tuyo todavía tiene 3 dígitos, escríbelo igual: luego elegirás uno nuevo."
        value={pin}
        onChange={setPin}
      />
      <RememberMe checked={keep} onChange={setKeep} />
      <button disabled={busy}>{busy ? "Entrando…" : "Entrar"}</button>
      {forgotten}
    </form>
  );
}

export default function PinLogin() {
  return (
    <AccessPage>
      <LoginForm onDone={() => window.location.replace("/")} />
    </AccessPage>
  );
}
