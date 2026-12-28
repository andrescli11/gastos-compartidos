"use client";
import { CaretDownIcon, PlusIcon, XIcon } from "@phosphor-icons/react";
import { useId, useRef, useState, type ReactNode } from "react";
import { decimal as money } from "@/domain/expense-chat";
import {
  choose,
  draftTotal,
  each,
  everyoneItem,
  isCharge,
  ITEM_LIMITS,
  itemPeople,
  signed,
  type DraftItem,
  draftItems,
  type ExpenseItem,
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

/** The items of a saved expense and who pays each one, folded. */
export function SavedItems({
  expense,
  name,
}: {
  expense: {
    items?: ExpenseItem[];
    splits: { participantId: string }[];
  };
  name: (id: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const people = expense.splits.map((part) => part.participantId);
  const items = draftItems(expense.items ?? [], people);
  if (!items.length) return null;
  const shared = people.length > 1 && items.some((item) => !item.extra);
  return (
    <details
      className={styles.saved}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        {open ? "Ocultar" : "Ver"}{" "}
        {items.length === 1 ? "1 ítem" : `los ${items.length} ítems`}
      </summary>
      <ul className={styles.payerItems}>
        {items.map((item, index) => (
          <li key={index}>
            <span>
              <strong>{item.name}</strong>
              <span>{item.amount}</span>
            </span>
            {shared ? (
              <span>
                {item.extra
                  ? "Según lo que consumió cada uno"
                  : whoPays(item, people, name)}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}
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
/** People to choose from, one by one. */
export function PeopleChips({
  everyone,
  chosen,
  name,
  disabled,
  all = true,
  onChange,
}: {
  everyone: string[];
  chosen: string[];
  name: (id: string) => string;
  disabled?: boolean;
  /** Whether everybody can be chosen from here at once. */
  all?: boolean;
  onChange: (ids: string[]) => void;
}) {
  return (
    <div className={styles.chips}>
      {all ? (
        <Chip
          checked={chosen.length === everyone.length}
          disabled={disabled}
          onChange={(on) => onChange(on ? everyone : [])}
        >
          Todos
        </Chip>
      ) : null}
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

/** How many are chosen, with everybody and nobody one press away. */
function AllOrNone({
  everyone,
  chosen,
  disabled,
  onChange,
}: {
  everyone: string[];
  chosen: string[];
  disabled?: boolean;
  onChange: (ids: string[]) => void;
}) {
  return (
    <div className={styles.allOrNone}>
      <span>
        <strong>
          {chosen.length} de {everyone.length}
        </strong>{" "}
        {everyone.length === 1 ? "persona" : "personas"}
      </span>
      {(
        [
          ["Todos", everyone],
          ["Ninguno", []],
        ] as const
      ).map(([label, ids]) => (
        // Not `disabled`: the focus would be lost on pressing it.
        <button
          key={label}
          type="button"
          disabled={disabled}
          aria-disabled={chosen.length === ids.length}
          onClick={() => {
            if (chosen.length !== ids.length) onChange([...ids]);
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Who pays each item, one by one: each opens in its place to choose. */
export function ItemPayers({
  items,
  everyone,
  name,
  format,
  title,
  note,
  first = null,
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
  /** The item open from the start. */
  first?: number | null;
  disabled?: boolean;
  onChange: (items: DraftItem[]) => void;
  /** How to go on once the list is right. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState<number | null>(first);
  const [shown, setShown] = useState(items);
  /** What the assistant changed after a message, until it is changed here. */
  const [news, setNews] = useState<number[]>([]);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  if (shown !== items) {
    setShown(items);
    const paying = (item: DraftItem) =>
      item.extra ? "extra" : itemPeople(item, everyone).join();
    const same =
      shown.length === items.length &&
      shown.every((item, at) => item.name === items[at].name);
    setNews(
      same
        ? items.flatMap((item, at) =>
            paying(item) === paying(shown[at]) ? [] : [at],
          )
        : [],
    );
    // What was open may not be what the message was about.
    setOpen(same && open !== null && items[open] ? open : null);
  }
  /** Without people it goes in proportion to what each one had. */
  function pick(at: number, ids: string[] | null) {
    const next = items.map((item, index) =>
      index === at
        ? {
            ...item,
            extra: !ids,
            ...choose(ids ?? everyone, everyone),
          }
        : item,
    );
    setShown(next);
    setNews(news.filter((other) => other !== at));
    onChange(next);
  }
  function go(at: number | null, from: number) {
    setOpen(at);
    requestAnimationFrame(() => {
      const row = list.current?.querySelector<HTMLElement>(
        `[data-item="${at ?? from}"]`,
      );
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "nearest" });
    });
  }
  return (
    <div className={styles.payers}>
      <h3 id={`${id}-list`} tabIndex={-1}>
        {title}
      </h3>
      <p>{note}</p>
      <ul aria-labelledby={`${id}-list`} ref={list}>
        {items.map((item, at) => {
          const people = itemPeople(item, everyone);
          const value = signed(item.amount) ?? 0n;
          const text = (
            <span className={styles.payer}>
              <span>
                <strong>{item.name}</strong>
                <span>{show(item.amount)}</span>
              </span>
              <span data-missing={!item.extra && !people.length}>
                <span>
                  {item.extra
                    ? "Según lo que consumió cada uno"
                    : whoPays(item, everyone, name)}
                </span>
                {!item.extra && people.length > 1 ? (
                  <span>{money(each(value, people.length))} c/u</span>
                ) : null}
              </span>
              {item.marked || news.includes(at) ? (
                <span className={styles.flags}>
                  {news.includes(at) ? <span>Actualizado</span> : null}
                  {item.marked ? <span>Señalado en la boleta</span> : null}
                </span>
              ) : null}
            </span>
          );
          // A discount belongs to what each one had.
          if (item.extra && !isCharge(item))
            return (
              <li key={at} className={styles.payerRow}>
                {text}
              </li>
            );
          const next = items.findIndex(
            (other, index) => index > at && (!other.extra || isCharge(other)),
          );
          return (
            <li key={at} data-open={open === at}>
              <button
                type="button"
                className={styles.payerRow}
                data-item={at}
                aria-expanded={open === at}
                aria-controls={open === at ? `${id}-${at}` : undefined}
                onClick={() => setOpen(open === at ? null : at)}
              >
                {text}
                <CaretDownIcon size={18} aria-hidden="true" />
              </button>
              {open === at ? (
                <div
                  id={`${id}-${at}`}
                  role="group"
                  aria-label={`Quiénes pagan ${item.name}`}
                  className={styles.picker}
                >
                  {isCharge(item) &&
                  items.some((other) => other !== item && !other.extra) ? (
                    <div className={styles.chips}>
                      <Chip
                        type="radio"
                        name={`${id}-${at}-how`}
                        checked={item.extra}
                        disabled={disabled}
                        onChange={() => pick(at, null)}
                      >
                        Según lo consumido
                      </Chip>
                      <Chip
                        type="radio"
                        name={`${id}-${at}-how`}
                        checked={!item.extra}
                        disabled={disabled}
                        onChange={() => pick(at, everyone)}
                      >
                        En partes iguales
                      </Chip>
                    </div>
                  ) : null}
                  {item.extra ? null : (
                    <>
                      <AllOrNone
                        everyone={everyone}
                        chosen={people}
                        disabled={disabled}
                        onChange={(ids) => pick(at, ids)}
                      />
                      <PeopleChips
                        everyone={everyone}
                        chosen={people}
                        name={name}
                        disabled={disabled}
                        all={false}
                        onChange={(ids) => pick(at, ids)}
                      />
                    </>
                  )}
                  <p role="status" data-missing={!item.extra && !people.length}>
                    {item.extra
                      ? "Quien consumió más, paga más."
                      : people.length
                        ? people.length > 1
                          ? `Entre ${people.length}: ${format(each(value, people.length))} cada uno`
                          : `1 persona: ${format(value)}`
                        : "Elige al menos una persona"}
                  </p>
                  <button
                    type="button"
                    className={styles.secondary}
                    disabled={disabled || (!item.extra && !people.length)}
                    onClick={() => go(next < 0 ? null : next, at)}
                  >
                    {next < 0 ? "Listo" : "Siguiente ítem"}
                  </button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {children}
    </div>
  );
}
