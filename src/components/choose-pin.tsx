"use client";
import { useState, type FormEvent } from "react";
import { validNewPin, weakPin, weakPinMessage } from "@/domain/users";
import PhoneField from "./phone-field";
import PinField from "./pin-field";
import { message, usersApi } from "./users-client";
import type { Entered, Invitation } from "./users-types";
import styles from "./users.module.css";

/** The PIN that only its owner knows: first login, or a link to change it. */
export default function ChoosePin({
  token,
  invitation,
  initial,
  onDone,
}: {
  token: string;
  invitation: Invitation;
  /** Came from typing the current PIN, not from a link. */
  initial: boolean;
  onDone: (who: Entered) => void;
}) {
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const phone = new FormData(event.currentTarget).get("phone");
    if (!validNewPin(pin)) return setError("El PIN tiene 6 dígitos.");
    if (weakPin(pin, invitation.phone)) return setError(weakPinMessage);
    if (pin !== again) {
      setAgain("");
      return setError("Los dos PIN no coinciden. Repítelo.");
    }
    setBusy(true);
    setError("");
    try {
      onDone(
        await usersApi<Entered>("/api/access/invitation", {
          operation: "pin",
          token,
          pin,
          ...(phone ? { phone } : {}),
        }),
      );
    } catch (cause) {
      setError(message(cause));
      setBusy(false);
    }
  }
  return (
    <form className={styles.form} onSubmit={(event) => void submit(event)}>
      <h2>Elige tu PIN</h2>
      <p className={styles.muted}>
        {initial
          ? "Cámbialo ahora para que solo tú puedas entrar."
          : `Hola, ${invitation.name}. Con él entrarás desde ahora${invitation.username ? `, junto con tu usuario ${invitation.username}` : ""}.`}
      </p>
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : null}
      {invitation.username ? (
        <input
          type="text"
          name="username"
          autoComplete="username"
          value={invitation.username}
          readOnly
          hidden
        />
      ) : null}
      {invitation.needsPhone ? (
        <PhoneField
          required
          help="También podrás entrar con él en lugar de tu usuario."
        />
      ) : null}
      <PinField
        label="PIN nuevo de 6 dígitos"
        value={pin}
        onChange={setPin}
        autoFocus={!invitation.needsPhone}
      />
      <PinField label="Repite el PIN" value={again} onChange={setAgain} />
      <p className={styles.note}>
        No puede ser parte de tu celular ni una serie como 123456.
      </p>
      <button disabled={busy}>
        {busy ? "Guardando…" : "Guardar y entrar"}
      </button>
    </form>
  );
}
