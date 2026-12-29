"use client";
import { UsersThreeIcon } from "@phosphor-icons/react";
import { useId, useState } from "react";
import { inviteModes, type InviteMode } from "@/domain/invite";
import { Option } from "./split-parts";
import styles from "./reparto.module.css";

/** One way in: how each one says their share is chosen afterwards. */
export function InviteOffer({
  disabled,
  onClick,
}: {
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <div className={`${styles.sheet} ${styles.offer}`}>
      <button type="button" disabled={disabled} onClick={onClick}>
        <UsersThreeIcon size={20} aria-hidden="true" />
        Invitar a unirse al gasto
      </button>
      <p className={styles.soft}>
        Cada persona indica su parte desde un enlace o un código QR.
      </p>
    </div>
  );
}

export function PeopleStepper({
  value,
  min = 2,
  disabled = false,
  onChange,
}: {
  value: number;
  min?: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <div className={styles.stepper}>
      <button
        type="button"
        aria-label="Una persona menos"
        disabled={disabled || value <= min}
        onClick={() => onChange(value - 1)}
      >
        −
      </button>
      <output aria-live="polite" aria-label="Personas">
        {value}
      </output>
      <button
        type="button"
        aria-label="Una persona más"
        disabled={disabled || value >= 50}
        onClick={() => onChange(value + 1)}
      >
        +
      </button>
    </div>
  );
}

/** How each one will say their share, and how many they are if it is known. */
export default function InviteOptions({
  hasItems,
  least = 2,
  busy,
  onCreate,
  onBack,
}: {
  hasItems: boolean;
  /** Those who also paid are already in. */
  least?: number;
  busy: boolean;
  onCreate: (mode: InviteMode, people: number | null) => void;
  onBack?: () => void;
}) {
  const id = useId();
  const [mode, setMode] = useState<InviteMode>(hasItems ? "items" : "equal");
  const [known, setKnown] = useState(false);
  const [people, setPeople] = useState(Math.max(4, least));
  return (
    <div className={styles.columns}>
      <fieldset disabled={busy}>
        <legend>¿Cómo indicará cada uno su parte?</legend>
        {(["items", "amount", "equal"] as const).map((value) => (
          <Option
            key={value}
            group={id + "modo"}
            checked={mode === value}
            disabled={value === "items" && !hasItems}
            title={inviteModes[value][0]}
            detail={
              value === "items" && !hasItems
                ? "Este gasto no tiene sus ítems. El asistente IA los lee de la cuenta."
                : inviteModes[value][1]
            }
            onChange={() => setMode(value)}
          />
        ))}
      </fieldset>
      <div className={styles.stack}>
        <fieldset disabled={busy}>
          <legend>¿Cuántas personas son, contigo?</legend>
          <Option
            group={id + "cuantos"}
            checked={!known}
            title="Aún no lo sé"
            detail="Puedes definirlo después."
            onChange={() => setKnown(false)}
          />
          <div className={styles.counted}>
            <Option
              group={id + "cuantos"}
              checked={known}
              title="Somos"
              onChange={() => setKnown(true)}
            />
            <PeopleStepper
              value={people}
              min={least}
              onChange={(value) => {
                setPeople(value);
                setKnown(true);
              }}
            />
          </div>
        </fieldset>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.primary}
            disabled={busy}
            onClick={() => onCreate(mode, known ? people : null)}
          >
            {busy ? "Creando…" : "Crear invitación"}
          </button>
          {onBack ? (
            <button
              type="button"
              className={`${styles.link} ${styles.center}`}
              disabled={busy}
              onClick={onBack}
            >
              Volver
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
