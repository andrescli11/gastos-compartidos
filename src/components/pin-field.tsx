"use client";
import { useId, type Ref } from "react";
import styles from "./users.module.css";

/** One real field over six boxes, so keyboards and password managers work. */
export default function PinField({
  label,
  help,
  value,
  onChange,
  current = false,
  hideLabel = false,
  disabled,
  autoFocus,
  ref,
}: {
  label: string;
  help?: string;
  value: string;
  onChange: (value: string) => void;
  /** The PIN in use, instead of a new one. */
  current?: boolean;
  hideLabel?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  ref?: Ref<HTMLInputElement>;
}) {
  const id = useId();
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={hideLabel ? styles.hidden : undefined}>
        {label}
      </label>
      <div className={styles.pin}>
        <input
          ref={ref}
          id={id}
          type="password"
          inputMode="numeric"
          autoComplete={current ? "current-password" : "new-password"}
          maxLength={6}
          required
          disabled={disabled}
          autoFocus={autoFocus}
          value={value}
          aria-describedby={help ? `${id}-help` : undefined}
          onChange={(event) =>
            onChange(event.target.value.replace(/\D/g, "").slice(0, 6))
          }
        />
        <div aria-hidden="true">
          {Array.from({ length: 6 }, (_, index) => (
            <span
              key={index}
              data-next={index === Math.min(value.length, 5) || undefined}
            >
              {index < value.length ? "•" : ""}
            </span>
          ))}
        </div>
      </div>
      {help ? (
        <p id={`${id}-help`} className={styles.help}>
          {help}
        </p>
      ) : null}
    </div>
  );
}
