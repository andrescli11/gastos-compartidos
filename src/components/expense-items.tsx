"use client";
import { PlusIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { decimal as money } from "@/domain/expense-chat";
import {
  choose,
  draftTotal,
  each,
  everyoneItem,
  ITEM_LIMITS,
  itemPeople,
  signed,
  type DraftItem,
} from "@/domain/expense-items";
import styles from "./expense-guide.module.css";

/** «Ana, Hugo e Inés». */
export function joinNames(names: string[]) {
  const last = names.at(-1);
  if (names.length < 2 || !last) return last ?? "";
  const and = /^h?[ií](?![eé])/i.test(last) ? "e" : "y";
  return `${names.slice(0, -1).join(", ")} ${and} ${last}`;
}
export function whoPays(
  item: Pick<DraftItem, "who" | "people">,
  everyone: string[],
  name: (id: string) => string,
) {
  const people = itemPeople(item, everyone);
  if (!people.length) return "Falta elegir quién lo paga";
  if (people.length === everyone.length) return "Todos";
  const out = everyone.filter((id) => !people.includes(id));
  if (out.length <= 3 && out.length < people.length)
    return `Todos menos ${joinNames(out.map(name))}`;
  return people.length <= 3
    ? joinNames(people.map(name))
    : `${name(people[0])} y ${people.length - 1} más`;
}
const absolute = (value: bigint) => (value < 0n ? -value : value);
const show = (text: string) => {
  const value = signed(text);
  return value === null
    ? "—"
    : `${value < 0n ? "-" : ""}${money(absolute(value))}`;
};
export const many = (count: number, one: string, more: string) =>
  count === 1 ? `1 ${one}` : `${count} ${more}`;

/** The items as they were read, only to check them. */
export function ItemList({ items }: { items: DraftItem[] }) {
  return (
    <ul className={styles.items}>
      {items.map((item, index) => (
        <li key={index}>
          <span>{item.name || "Sin nombre"}</span>
          <span>{show(item.amount)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Corrects names and amounts, adds and removes. */
export function ItemFields({
  items,
  disabled,
  onChange,
}: {
  items: DraftItem[];
  disabled?: boolean;
  onChange: (items: DraftItem[]) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const change = (at: number, values: Partial<DraftItem>) =>
    onChange(
      items.map((item, index) =>
        index === at ? { ...item, ...values } : item,
      ),
    );
  return (
    <div className={styles.itemFields} ref={list}>
      {items.map((item, index) => (
        <div key={index} className={styles.itemField}>
          <input
            aria-label={`Ítem ${index + 1}`}
            value={item.name}
            maxLength={ITEM_LIMITS.name}
            disabled={disabled}
            aria-invalid={!item.name.trim()}
            onChange={(event) => change(index, { name: event.target.value })}
          />
          <input
            aria-label={`Importe de ${item.name || `ítem ${index + 1}`}`}
            inputMode={item.extra ? "text" : "decimal"}
            value={item.amount}
            maxLength={16}
            disabled={disabled}
            aria-invalid={signed(item.amount) === null}
            onChange={(event) => change(index, { amount: event.target.value })}
          />
          <button
            type="button"
            className={styles.icon}
            aria-label={`Quitar ${item.name || `ítem ${index + 1}`}`}
            disabled={disabled}
            onClick={() => {
              onChange(items.filter((_, at) => at !== index));
              requestAnimationFrame(() =>
                list.current?.querySelector<HTMLElement>("input,a")?.focus(),
              );
            }}
          >
            <XIcon size={18} aria-hidden="true" />
          </button>
        </div>
      ))}
      <button
        type="button"
        className={styles.link}
        disabled={disabled || items.length >= ITEM_LIMITS.items}
        onClick={() => {
          onChange([...items, everyoneItem("", "")]);
          requestAnimationFrame(() =>
            list.current
              ?.querySelector<HTMLElement>(
                `[aria-label="Ítem ${items.length + 1}"]`,
              )
              ?.focus(),
          );
        }}
      >
        <PlusIcon size={16} weight="bold" aria-hidden="true" /> Agregar ítem
      </button>
    </div>
  );
}

/** What keeps the items from being used, in words; empty when they are fine. */
export function itemsProblem(
  items: DraftItem[],
  amount: string,
  format: (minor: bigint) => string,
) {
  if (!items.length) return "";
  if (items.some((item) => !item.name.trim()))
    return "Escribe el nombre de cada ítem.";
  if (
    items.some((item) => {
      const value = signed(item.amount);
      return value === null || (value < 0n && !item.extra);
    })
  )
    return "Revisa los importes: deben ser positivos y con hasta dos decimales.";
  if (items.every((item) => item.extra))
    return "Agrega al menos un ítem además de la propina o el descuento.";
  const sum = draftTotal(items)!;
  const total = signed(amount);
  if (total === null) return "Escribe el total.";
  return sum === total
    ? ""
    : `Los ítems suman ${format(sum)} y el total es ${format(total)}: ${
        sum < total ? "faltan" : "sobran"
      } ${format(absolute(total - sum))}.`;
}

/** Checkbox that looks like a chip. */
export function Chip({
  type = "checkbox",
  name,
  checked,
  disabled,
  onChange,
  children,
}: {
  type?: "checkbox" | "radio";
  name?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className={styles.chip} data-on={checked}>
      <input
        type={type}
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      {children}
    </label>
  );
}
/** People to choose from, with everybody at hand. */
export function PeopleChips({
  everyone,
  chosen,
  name,
  disabled,
  onChange,
}: {
  everyone: string[];
  chosen: string[];
  name: (id: string) => string;
  disabled?: boolean;
  onChange: (ids: string[]) => void;
}) {
  return (
    <div className={styles.chips}>
      <Chip
        checked={chosen.length === everyone.length}
        disabled={disabled}
        onChange={(on) => onChange(on ? everyone : [])}
      >
        Todos
      </Chip>
      {everyone.map((id) => (
        <Chip
          key={id}
          checked={chosen.includes(id)}
          disabled={disabled}
          onChange={(on) =>
            onChange(
              everyone.filter((other) =>
                other === id ? on : chosen.includes(other),
              ),
            )
          }
        >
          {name(id)}
        </Chip>
      ))}
    </div>
  );
}

/**
 * Who pays each item: mark one or several and choose their people. On a phone
 * one thing at a time; with more room, both at once.
 */
export function ItemPayers({
  items,
  everyone,
  name,
  format,
  title,
  note,
  initial = [],
  disabled,
  onChange,
  children,
}: {
  items: DraftItem[];
  everyone: string[];
  name: (id: string) => string;
  format: (minor: bigint) => string;
  title: string;
  note: string;
  /** Marked from the start: the ones pointed out on the receipt. */
  initial?: number[];
  disabled?: boolean;
  onChange: (items: DraftItem[]) => void;
  /** How to go on once the list is right. */
  children?: ReactNode;
}) {
  const [marked, setMarked] = useState<number[]>(initial);
  /** The items before choosing, to go back without changes. */
  const [before, setBefore] = useState<DraftItem[] | null>(null);
  const [touched, setTouched] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const picker = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const moved = useRef(false);
  const picking = before !== null;
  useEffect(() => {
    if (!moved.current) return;
    (picking ? picker : heading).current?.focus();
  }, [picking]);
  const chosen = marked.filter((at) => items[at] && !items[at].extra);
  const sets = chosen.map((at) => itemPeople(items[at], everyone));
  const same = sets.every((set) => set.join() === sets[0].join());
  const people = same ? (sets[0] ?? []) : [];
  const sum = draftTotal(chosen.map((at) => items[at])) ?? 0n;
  const one = chosen.length === 1;
  function pick(ids: string[]) {
    onChange(
      items.map((item, at) =>
        chosen.includes(at) ? { ...item, ...choose(ids, everyone) } : item,
      ),
    );
  }
  function open() {
    moved.current = true;
    setBefore(items);
  }
  function close(apply: boolean) {
    if (!apply && before) onChange(before);
    else {
      setMarked([]);
      setTouched(true);
    }
    setBefore(null);
  }
  return (
    <div className={styles.payers} data-picking={picking}>
      <div className={styles.payerList}>
        <h3 ref={heading} id={`${id}-list`} tabIndex={-1}>
          {title}
        </h3>
        <p>
          {touched
            ? "Para cambiar otros, márcalos. Si está bien, continúa."
            : note}
        </p>
        <ul aria-labelledby={`${id}-list`}>
          {items.map((item, at) => {
            const paying = itemPeople(item, everyone).length;
            const value = signed(item.amount) ?? 0n;
            const text = (
              <span className={styles.payer}>
                <span>
                  <strong>{item.name}</strong>
                  <span>{show(item.amount)}</span>
                </span>
                <span data-missing={!item.extra && !paying}>
                  <span>
                    {item.extra
                      ? "Según lo que consumió cada uno"
                      : whoPays(item, everyone, name)}
                  </span>
                  {!item.extra && paying > 1 ? (
                    <span>{money(each(value, paying))} c/u</span>
                  ) : null}
                </span>
              </span>
            );
            return (
              <li key={at}>
                {item.extra ? (
                  <div className={styles.payerRow}>{text}</div>
                ) : (
                  <label
                    className={styles.payerRow}
                    data-on={chosen.includes(at)}
                  >
                    <input
                      type="checkbox"
                      checked={chosen.includes(at)}
                      disabled={disabled}
                      onChange={(event) =>
                        setMarked((current) =>
                          event.target.checked
                            ? [...current, at].sort((a, b) => a - b)
                            : current.filter((other) => other !== at),
                        )
                      }
                    />
                    {text}
                  </label>
                )}
              </li>
            );
          })}
        </ul>
        {chosen.length ? (
          <button
            type="button"
            className={`${styles.primary} ${styles.phone} ${styles.atHand}`}
            disabled={disabled}
            onClick={open}
          >
            {one
              ? "Elegir quién lo paga"
              : `Elegir quién paga los ${chosen.length}`}
          </button>
        ) : null}
      </div>
      {chosen.length ? (
        <div className={styles.picker}>
          <h3 ref={picker} tabIndex={-1}>
            <span className={styles.phone}>
              {one
                ? "¿Quiénes pagan este ítem?"
                : `¿Quiénes pagan estos ${chosen.length} ítems?`}
            </span>
            <span className={styles.wide}>
              {one
                ? "¿Quiénes pagan el ítem marcado?"
                : `¿Quiénes pagan los ${chosen.length} ítems marcados?`}
            </span>
          </h3>
          <p className={styles.phone}>
            {joinNames(chosen.map((at) => items[at].name))}
          </p>
          {same ? null : (
            <p>
              Hoy los pagan personas distintas. Lo que elijas valdrá para todos
              los marcados.
            </p>
          )}
          <PeopleChips
            everyone={everyone}
            chosen={people}
            name={name}
            disabled={disabled}
            onChange={pick}
          />
          <dl className={styles.rows}>
            {one ? null : (
              <div>
                <dt>Los {chosen.length} ítems</dt>
                <dd>{format(sum)}</dd>
              </div>
            )}
            <div>
              <dt>{people.length ? `Entre ${people.length}` : "Sin elegir"}</dt>
              <dd>
                {people.length
                  ? `${format(each(sum, people.length))}${people.length > 1 ? " cada uno" : ""}`
                  : "Elige al menos una persona"}
              </dd>
            </div>
          </dl>
          <button
            type="button"
            className={`${styles.primary} ${styles.phone}`}
            disabled={disabled || !people.length}
            onClick={() => close(true)}
          >
            Listo
          </button>
          <button
            type="button"
            className={`${styles.secondary} ${styles.phone}`}
            disabled={disabled}
            onClick={() => close(false)}
          >
            Volver a los ítems
          </button>
        </div>
      ) : null}
      <div
        className={`${styles.payerFoot} ${chosen.length ? styles.wide : ""}`}
      >
        {children}
      </div>
    </div>
  );
}
