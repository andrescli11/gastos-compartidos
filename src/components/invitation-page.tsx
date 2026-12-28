"use client";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  proposedUsername,
  validNewPin,
  weakPin,
  weakPinMessage,
} from "@/domain/users";
import ChoosePin from "./choose-pin";
import PhoneField from "./phone-field";
import PinField from "./pin-field";
import { AccessPage, LoginForm, RememberMe } from "./pin-login";
import { currentMonth } from "./space-client";
import { message, remember, usersApi, UsersError } from "./users-client";
import type { Entered, Invitation } from "./users-types";
import styles from "./users.module.css";

const path = "/api/access/invitation";
const home = () => window.location.replace("/");

export default function InvitationPage() {
  const [token, setToken] = useState("");
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  /** The user already inside on this device. */
  const [session, setSession] = useState<{ name: string; csrf: string } | null>(
    null,
  );
  const [step, setStep] = useState<"register" | "login">("register");
  const [username, setUsername] = useState("");
  const [edited, setEdited] = useState(false);
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const readSession = useCallback(async () => {
    try {
      const data = await usersApi<{
        dashboard: { displayName: string };
        csrfToken: string;
      }>(`/api/spaces?month=${currentMonth()}`);
      setSession({ name: data.dashboard.displayName, csrf: data.csrfToken });
    } catch {
      setSession(null);
    }
  }, []);
  useEffect(() => {
    let active = true;
    // After «#», so it never reaches the logs of the server.
    const value = window.location.hash.slice(1);
    void (async () => {
      try {
        const [seen] = await Promise.all([
          usersApi<{ invitation: Invitation }>(path, {
            operation: "view",
            token: value,
          }),
          readSession(),
        ]);
        if (!active) return;
        setToken(value);
        setInvitation(seen.invitation);
        setUsername(proposedUsername(seen.invitation.name));
      } catch (cause) {
        if (active)
          setError(
            cause instanceof UsersError && [400, 401].includes(cause.status)
              ? "Este enlace no está completo. Ábrelo de nuevo desde el mensaje que recibiste."
              : message(cause),
          );
      }
    })();
    return () => {
      active = false;
    };
  }, [readSession]);

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    if (!validNewPin(pin)) return setError("El PIN tiene 6 dígitos.");
    if (weakPin(pin, String(fields.get("phone")).replace(/\D/g, "")))
      return setError(weakPinMessage);
    if (pin !== again) {
      setAgain("");
      return setError("Los dos PIN no coinciden. Repítelo.");
    }
    setBusy(true);
    setError("");
    try {
      const who = await usersApi<Entered>(path, {
        operation: "register",
        token,
        name: fields.get("name"),
        username: username.trim().toLowerCase(),
        phone: fields.get("phone"),
        pin,
      });
      remember(keep ? { login: who.username, name: who.name } : null);
      home();
    } catch (cause) {
      if (
        cause instanceof UsersError &&
        typeof cause.data.suggestion === "string"
      )
        setUsername(cause.data.suggestion);
      setError(message(cause));
      setBusy(false);
    }
  }
  async function accept() {
    if (!session || busy) return;
    setBusy(true);
    setError("");
    try {
      await usersApi(path, { operation: "link", token }, session.csrf);
      home();
    } catch (cause) {
      setError(message(cause));
      setBusy(false);
    }
  }

  const problem = error ? (
    <p role="alert" className="error">
      {error}
    </p>
  ) : null;
  if (!invitation)
    return (
      <AccessPage>
        {problem ?? <p role="status">Abriendo el enlace…</p>}
        {error ? (
          <p>
            <a className={styles.link} href="/entrar">
              Entrar con mi usuario
            </a>
          </p>
        ) : null}
      </AccessPage>
    );
  if (invitation.kind === "pin")
    return (
      <AccessPage>
        <ChoosePin
          token={token}
          invitation={invitation}
          initial={false}
          onDone={(who) => {
            remember({ login: who.username, name: who.name });
            home();
          }}
        />
      </AccessPage>
    );
  const spaces = invitation.spaces ?? [];
  const welcome = (
    <p className={styles.note}>
      <strong>{invitation.inviter} te invitó</strong> a compartir gastos
      {spaces.length
        ? ` en ${spaces.map((name) => `«${name}»`).join(", ")}`
        : ""}
      .
    </p>
  );
  if (session)
    return (
      <AccessPage>
        {welcome}
        <div className={styles.form}>
          <h2>¿Aceptar como {session.name}?</h2>
          <p className={styles.muted}>
            Verás los espacios que comparten y desde ahora registrarás tus
            propios gastos.
          </p>
          {problem}
          <button disabled={busy} onClick={() => void accept()}>
            {busy ? "Aceptando…" : "Aceptar invitación"}
          </button>
          <button
            type="button"
            className={styles.link}
            disabled={busy}
            onClick={() => {
              setSession(null);
              setError("");
            }}
          >
            No soy {session.name}
          </button>
        </div>
      </AccessPage>
    );
  if (step === "login")
    return (
      <AccessPage>
        {welcome}
        <LoginForm onDone={() => void readSession()} />
        <button
          type="button"
          className={styles.link}
          onClick={() => setStep("register")}
        >
          Crear un usuario nuevo
        </button>
      </AccessPage>
    );
  return (
    <AccessPage>
      {welcome}
      <form className={styles.form} onSubmit={(event) => void register(event)}>
        <h2 className={styles.hidden}>Crear mi usuario</h2>
        {problem}
        <div className={styles.field}>
          <label htmlFor="invited-name">Nombre y apellido</label>
          <input
            id="invited-name"
            name="name"
            autoComplete="name"
            required
            maxLength={100}
            defaultValue={invitation.name}
            onChange={(event) => {
              if (!edited) setUsername(proposedUsername(event.target.value));
            }}
          />
        </div>
        <PhoneField required defaultValue={invitation.phone} />
        <UsernameField
          value={username}
          onChange={(value) => {
            setEdited(true);
            setUsername(value);
          }}
        />
        <PinField
          label="Crea tu PIN de 6 dígitos"
          help="No puede ser parte de tu celular ni una serie como 123456."
          value={pin}
          onChange={setPin}
        />
        <PinField label="Repite el PIN" value={again} onChange={setAgain} />
        <RememberMe checked={keep} onChange={setKeep} />
        <button disabled={busy}>
          {busy ? "Creando…" : "Crear mi usuario"}
        </button>
        <button
          type="button"
          className={styles.link}
          onClick={() => {
            setError("");
            setStep("login");
          }}
        >
          Ya tengo usuario
        </button>
      </form>
    </AccessPage>
  );
}

export function UsernameField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className={styles.field}>
      <label htmlFor="new-username">Nombre de usuario</label>
      <input
        id="new-username"
        name="new-username"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        required
        minLength={3}
        maxLength={40}
        pattern="[A-Za-z][A-Za-z0-9_]{2,39}"
        title="Entre 3 y 40 letras sin tilde, números o guion bajo; empieza con una letra"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-describedby="new-username-help"
      />
      <p id="new-username-help" className={styles.help}>
        Se propone solo. Puedes cambiarlo.
      </p>
    </div>
  );
}
