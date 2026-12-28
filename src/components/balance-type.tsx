"use client";
import { useState } from "react";
import { spaceCommand } from "./space-client";
import type { BalanceType } from "./spaces-home";
import { UsersWindow } from "./users-window";
import styles from "./users.module.css";

const names = { pair: "Por persona", group: "Consolidado" };
const options: { value: BalanceType; help: string }[] = [
  { value: "pair", help: "Cada uno le paga a quien puso el dinero." },
  {
    value: "group",
    help: "Se compensan las deudas entre todos y quedan menos pagos.",
  },
];

export function BalanceTypeChoice({
  value,
  disabled,
  onChange,
}: {
  value: BalanceType;
  disabled: boolean;
  onChange: (value: BalanceType) => void;
}) {
  return (
    <fieldset className={styles.choice} disabled={disabled}>
      <legend>¿Cómo se liquidan los saldos?</legend>
      {options.map((option) => (
        <label key={option.value} className={styles.check}>
          <input
            type="radio"
            name="balance-type"
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          <span>
            {names[option.value]}
            <small>{option.help}</small>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** Everybody reads it; only the creator of the space changes it. */
export function BalanceTypeControl({
  space,
  value,
  csrf,
  canChange,
  disabled,
  onChanged,
}: {
  space: string;
  value: BalanceType;
  csrf: string;
  canChange: boolean;
  disabled: boolean;
  onChanged: (value: BalanceType) => void;
}) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState(value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await spaceCommand(csrf, crypto.randomUUID(), {
        operation: "balanceType",
        space,
        type: chosen,
      });
      setOpen(false);
      onChanged(chosen);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={styles.balanceType}>
      Tipo de liquidación: <strong>{names[value]}</strong>
      {canChange ? (
        <button
          type="button"
          className={styles.link}
          aria-label="Cambiar tipo de liquidación"
          disabled={disabled}
          onClick={() => {
            setChosen(value);
            setError("");
            setOpen(true);
          }}
        >
          Cambiar
        </button>
      ) : null}
      {open ? (
        <UsersWindow
          title="Tipo de liquidación"
          busy={busy}
          onClose={() => setOpen(false)}
        >
          {error ? (
            <span role="alert" className="error">
              {error}
            </span>
          ) : null}
          <div className={styles.form}>
            <BalanceTypeChoice
              value={chosen}
              disabled={busy}
              onChange={setChosen}
            />
            <span className={styles.note}>
              Vale para todos en este espacio. No cambia los gastos ni los pagos
              ya registrados.
            </span>
            <button type="button" disabled={busy} onClick={() => void save()}>
              {busy ? "Guardando…" : "Guardar"}
            </button>
          </div>
        </UsersWindow>
      ) : null}
    </div>
  );
}
