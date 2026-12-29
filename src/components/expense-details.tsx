"use client";
import { useEffect, useId, useState } from "react";
import {
  BANK_LIMITS,
  guessPlace,
  knownPlaces,
  PLACE_LIMIT,
  placeBeyond,
  suggestName,
  type BankNote,
  type Hint,
} from "@/domain/expense-source";
import type { ExpenseRecord } from "@/server/expense-repository";
import { spaceApi } from "./space-client";
import styles from "./expense-entry.module.css";

export type Details = {
  /** The name somebody wrote. Empty while the app suggests one. */
  description: string;
  /** What was bought, to suggest the name. */
  what: string;
  spentOn: string;
  place?: string;
  bank?: BankNote;
  /** The place came from earlier expenses. */
  placeFound?: boolean;
  /** The suggested place was turned down. */
  noPlace?: boolean;
};
export const suggestedName = (details: Details, hints: Hint[] = []) =>
  suggestName({ ...details, place: details.place?.trim() }, hints);
/** The name it is saved with. It is never empty. */
export const nameOf = (details: Details, hints?: Hint[]) =>
  details.description.trim() || suggestedName(details, hints);

/** What the account knows of its own expenses. Nothing depends on it. */
export function useHints(key: unknown = true) {
  const [hints, setHints] = useState<Hint[]>([]);
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    void spaceApi<{ hints: Hint[] }>("?hints=1", { signal: controller.signal })
      .then((data) => {
        if (Array.isArray(data.hints)) setHints(data.hints);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [key]);
  return hints;
}

export function PlaceQuestion({
  details,
  hints,
  disabled,
  onChange,
}: {
  details: Details;
  hints: Hint[];
  disabled?: boolean;
  onChange: (values: Partial<Details>) => void;
}) {
  if (details.place?.trim() || details.noPlace) return null;
  const place = guessPlace(details.bank, hints)?.place;
  if (!place) return null;
  return (
    <div className={styles.ask}>
      <span>¿Fue en {place}?</span>
      <button
        type="button"
        className={styles.link}
        disabled={disabled}
        aria-label={`Sí, fue en ${place}`}
        onClick={() => onChange({ place, placeFound: false })}
      >
        Sí
      </button>
      <button
        type="button"
        className={styles.link}
        disabled={disabled}
        aria-label={`No fue en ${place}`}
        onClick={() => onChange({ noPlace: true })}
      >
        No
      </button>
    </div>
  );
}

/** Name and place. Neither is required: the name is suggested when missing. */
export function DetailsFields({
  details,
  hints = [],
  label = "",
  nameId,
  onChange,
}: {
  details: Details;
  hints?: Hint[];
  /** «gasto 2», when there are several. */
  label?: string;
  nameId?: string;
  onChange: (values: Partial<Details>) => void;
}) {
  const id = useId();
  /** Emptied on purpose: the suggestion comes back on leaving the field. */
  const [emptied, setEmptied] = useState(false);
  const suggestion = suggestedName(details, hints);
  // With only the date there is nothing worth filling in yet.
  const useful = !!(details.what || details.place?.trim() || details.bank);
  const suggested = !details.description && useful && !emptied;
  return (
    <>
      <div className={`${styles.wide} ${styles.detail}`}>
        <label>
          Nombre
          <input
            id={nameId}
            aria-label={`Nombre ${label}`.trim()}
            aria-describedby={`${id}-nombre`}
            maxLength={240}
            placeholder={suggestion}
            value={suggested ? suggestion : details.description}
            onFocus={(event) => {
              if (suggested) event.target.select();
            }}
            onBlur={() => setEmptied(false)}
            onChange={(event) => {
              const text = event.target.value;
              setEmptied(!text);
              onChange({ description: text === suggestion ? "" : text });
            }}
          />
        </label>
        <p id={`${id}-nombre`}>
          {details.description
            ? ""
            : suggested
              ? "Sugerido. Puedes escribir otro."
              : `Opcional. Si no escribes uno, será «${suggestion}».`}
        </p>
      </div>
      <div className={`${styles.wide} ${styles.detail}`}>
        <label>
          Lugar
          <input
            aria-label={`Lugar ${label}`.trim()}
            aria-describedby={`${id}-lugar`}
            list={`${id}-lugares`}
            maxLength={PLACE_LIMIT}
            value={details.place ?? ""}
            onChange={(event) =>
              onChange({
                place: event.target.value,
                placeFound: false,
                noPlace: !event.target.value,
              })
            }
          />
        </label>
        <datalist id={`${id}-lugares`}>
          {knownPlaces(hints).map((place) => (
            <option key={place} value={place} />
          ))}
        </datalist>
        <PlaceQuestion details={details} hints={hints} onChange={onChange} />
        <p id={`${id}-lugar`}>
          {details.placeFound && details.place
            ? "Sugerido por tus gastos anteriores."
            : details.place
              ? ""
              : "Opcional. Local, tienda o empresa."}
        </p>
      </div>
    </>
  );
}

const bankLabels: Record<keyof BankNote, string> = {
  concept: "Concepto del banco",
  recipient: "Destinatario",
  note: "Mensaje",
  time: "Hora",
  method: "Medio de pago",
  operation: "N.º de operación",
};
const bankKeys = Object.keys(bankLabels) as (keyof BankNote)[];
/** As it was read. It only changes to correct the reading. */
export function BankData({
  bank,
  label = "",
  onChange,
}: {
  bank: BankNote | undefined;
  label?: string;
  /** Blank fields are dropped on saving. */
  onChange?: (bank: BankNote) => void;
}) {
  const [editing, setEditing] = useState(false);
  if (!bank) return null;
  return (
    <details className={styles.bank}>
      <summary aria-label={`Datos del banco ${label}`.trim()}>
        <span>Datos del banco</span>
        <span className={styles.link}>Ver</span>
      </summary>
      <p>
        Privados: solo los ven quien pagó y quien registró el gasto. Sirven para
        reconocer el lugar la próxima vez.
      </p>
      {editing ? (
        <div className={styles.fields}>
          {bankKeys.map((key) => (
            <label key={key}>
              {bankLabels[key]}
              <input
                type={key === "time" ? "time" : "text"}
                maxLength={BANK_LIMITS[key]}
                value={bank[key] ?? ""}
                onChange={(event) =>
                  onChange?.({ ...bank, [key]: event.target.value })
                }
              />
            </label>
          ))}
        </div>
      ) : (
        <>
          <dl>
            {bankKeys
              .filter((key) => bank[key])
              .map((key) => (
                <div key={key}>
                  <dt>{bankLabels[key]}</dt>
                  <dd>{bank[key]}</dd>
                </div>
              ))}
          </dl>
          {onChange ? (
            <button
              type="button"
              className={styles.link}
              onClick={() => setEditing(true)}
            >
              Corregir lectura
            </button>
          ) : null}
        </>
      )}
    </details>
  );
}

/** In the lists: only when the name does not say it already. */
export function PlaceNote({ expense }: { expense: ExpenseRecord }) {
  const place = placeBeyond(expense.description, expense.place);
  return place ? <span className="expense-moved">En {place}</span> : null;
}
/** What a search looks into. */
export const searchable = ({ description, place, bank }: ExpenseRecord) =>
  [description, place, bank?.concept, bank?.recipient]
    .filter(Boolean)
    .join(" ");
