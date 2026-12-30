"use client";
import { CaretRightIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { joinWords } from "@/domain/invite";
import { PersonLine } from "./split-parts";
import styles from "./reparto.module.css";

export type Place = "add" | "new" | "personal";
export type PlaceStep = "where" | Place;
/** Everybody who takes part, with whoever records it. */
export type PlacePerson = {
  id: string;
  name: string;
  me?: boolean;
  /** Already belongs to the space. */
  inside: boolean;
  /** Has a user: whoever does not will enter after creating one. */
  uses: boolean;
};
const away = (people: PlacePerson[]) =>
  joinWords(people.filter((one) => !one.inside).map((one) => one.name));
export const placeTitle = (
  step: PlaceStep,
  people: PlacePerson[],
  space: string,
) =>
  ({
    where: "¿Dónde guardamos este gasto?",
    add: `Agregar a ${away(people)} a ${space}`,
    new: "Crear un espacio nuevo",
    personal: "Guardar en tu Personal",
  })[step];

/** Where an expense is kept when somebody in it is not in its space. */
export default function SavePlace({
  step,
  people,
  space,
  description,
  joined = false,
  unnamed = false,
  busy,
  name,
  owing,
  split,
  onStep,
  onName,
  onSave,
}: {
  step: PlaceStep;
  people: PlacePerson[];
  space: { name: string; canAdd: boolean; expenses: number };
  description: string;
  /** They joined from the link. */
  joined?: boolean;
  /** Somebody has no name yet, so only Personal can keep it. */
  unnamed?: boolean;
  busy: boolean;
  /** Of the new space. */
  name: string;
  /** Who owes whom. */
  owing: ReactNode;
  /** The split, beside the question. */
  split: ReactNode;
  onStep: (step: PlaceStep) => void;
  onName: (name: string) => void;
  onSave: (place: Place) => void;
}) {
  const outside = people.filter((one) => !one.inside);
  const others = people.filter((one) => !one.me);
  const they = away(people);
  const save = (place: Place, text: string, ready = true) => (
    <div className={styles.actions}>
      <button
        type="button"
        className={styles.primary}
        disabled={busy || !ready}
        onClick={() => onSave(place)}
      >
        {busy ? "Guardando…" : text}
      </button>
      <button
        type="button"
        className={`${styles.link} ${styles.center}`}
        disabled={busy}
        onClick={() => onStep("where")}
      >
        Elegir otra opción
      </button>
    </div>
  );
  if (step === "where") {
    const within = others.filter((one) => one.inside);
    const one = outside.length === 1;
    const choice = (to: Place, text: string, note: string) => (
      <button
        type="button"
        className={styles.place}
        disabled={busy}
        onClick={() => {
          if (to === "new" && !name) onName(description.slice(0, 80));
          onStep(to);
        }}
      >
        <span>
          {text}
          <small>{note}</small>
        </span>
        <CaretRightIcon size={18} aria-hidden="true" />
      </button>
    );
    return (
      <div className={styles.columns}>
        <div className={styles.stack}>
          <p>
            {they}{" "}
            {joined ? `${one ? "se unió" : "se unieron"} al gasto, pero ` : ""}
            no {one ? "está" : "están"} en {space.name}.
            {within.length
              ? ` ${joinWords(within.map((person) => person.name))} sí.`
              : ""}
          </p>
          {unnamed ? (
            <p className={styles.soft}>
              Para agregarlos a un espacio, vuelve y ponles nombre.
            </p>
          ) : (
            <>
              {space.canAdd
                ? choice(
                    "add",
                    `Agregar a ${they} a ${space.name}`,
                    `${one ? "Verá" : "Verán"} todos los gastos de ${space.name}, también los anteriores.`,
                  )
                : null}
              {choice(
                "new",
                "Crear un espacio nuevo",
                `Solo ${joinWords(people.map((person) => (person.me ? "tú" : person.name)))}. Este gasto será el primero.`,
              )}
            </>
          )}
          {choice(
            "personal",
            "Guardarlo en tu Personal",
            `Cada uno verá solo este gasto. No se agrega nadie a ${space.name}.`,
          )}
        </div>
        <div className={styles.stack}>{split}</div>
      </div>
    );
  }
  if (step === "add")
    return (
      <div className={styles.stack}>
        <div className={styles.box}>
          <strong>
            {they} {outside.length === 1 ? "podrá" : "podrán"} ver
          </strong>
          <p>
            {space.expenses === 1
              ? "El único gasto"
              : `Los ${space.expenses} gastos`}{" "}
            de {space.name}, sus saldos y lo que se registre desde ahora.
            {outside.some((person) => !person.uses)
              ? " Quien no tiene cuenta entrará cuando cree su usuario."
              : ""}
          </p>
        </div>
        <div className={styles.card}>
          <strong>El gasto queda en {space.name}</strong>
          {owing}
        </div>
        <p className={styles.soft}>
          {others.length > outside.length
            ? `Se suma a los saldos que ya tienen en ${space.name}.`
            : `Los demás gastos de ${space.name} no cambian.`}
        </p>
        {save("add", `Agregar a ${they} y guardar`)}
      </div>
    );
  if (step === "new")
    return (
      <div className={styles.stack}>
        <label className={styles.field}>
          Nombre del espacio
          <input
            value={name}
            maxLength={80}
            disabled={busy}
            onChange={(event) => onName(event.target.value)}
          />
        </label>
        <h3>{people.length} personas</h3>
        <ul className={styles.people}>
          {people.map((person) => (
            <PersonLine
              key={person.id}
              name={person.me ? `${person.name} (tú)` : person.name}
              detail={
                person.me
                  ? "Crea el espacio"
                  : person.uses
                    ? "Ya usa la app"
                    : "Sin cuenta: podrá entrar cuando cree su usuario"
              }
            />
          ))}
        </ul>
        <p className={styles.soft}>
          El gasto queda aquí y no en {space.name}. Podrán registrar más gastos
          juntos.
        </p>
        {save("new", "Crear espacio y guardar", !!name.trim())}
      </div>
    );
  return (
    <div className={styles.stack}>
      <div className={styles.card}>
        <strong>Qué ve cada uno</strong>
        <p>
          {joinWords(others.map((person) => person.name))}{" "}
          {others.length === 1 ? "verá" : "verán"} solo este gasto y su parte.
          Nada más de tu Personal.
        </p>
      </div>
      <div className={styles.box}>{owing}</div>
      <p className={styles.soft}>
        No se suma a los saldos de {space.name}. Lo verás en Saldos, con cada
        persona.
      </p>
      {save("personal", "Guardar en Personal")}
    </div>
  );
}
