"use client";
import { useId, useState } from "react";
import { showPhone } from "@/domain/users";
import styles from "./users.module.css";

/** Peru by default; writing «+» changes the country. */
export default function PhoneField({
  defaultValue = "",
  required = false,
  help,
}: {
  defaultValue?: string | null;
  required?: boolean;
  help?: string;
}) {
  const id = useId();
  const [value, setValue] = useState(
    showPhone(defaultValue ?? "").replace(/^\+51 /, ""),
  );
  return (
    <div className={styles.field}>
      <label htmlFor={id}>Celular{required ? "" : " (opcional)"}</label>
      <div className={styles.phone}>
        {value.trim().startsWith("+") ? null : (
          <span aria-hidden="true">+51</span>
        )}
        <input
          id={id}
          name="phone"
          type="tel"
          inputMode="tel"
          autoComplete="off"
          maxLength={24}
          required={required}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          aria-describedby={help ? `${id}-help` : undefined}
        />
      </div>
      {help ? (
        <p id={`${id}-help`} className={styles.help}>
          {help}
        </p>
      ) : null}
    </div>
  );
}
