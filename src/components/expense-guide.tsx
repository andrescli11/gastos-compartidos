"use client";
import { CheckIcon, WarningIcon } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { decimal as money } from "@/domain/expense-chat";
import { mainPayer, payersProblem, whoPaid } from "@/domain/payers";
import { PayersPanel, WhoOwes, type PaidValue } from "./paid-by";
import {
  draftTotal,
  each,
  everyoneItem,
  itemDetail,
  itemPeople,
  itemSplit,
  signed,
  type DraftItem,
} from "@/domain/expense-items";
import {
  formatMoney,
  parseMoney,
  validateCustomSplit,
  type Currency,
} from "@/domain/money";
import { lookAlike } from "@/domain/file-reading";
import {
  BankData,
  DetailsFields,
  nameOf,
  PlaceQuestion,
  type Details,
} from "./expense-details";
import { fileLabel, Thumbnail, useAttached } from "./attached-files";
import {
  Chip,
  ItemFields,
  ItemList,
  ItemPayers,
  itemsProblem,
  joinNames,
  many,
  PeopleChips,
} from "./expense-items";
import {
  Acknowledgement,
  amongIds,
  equalParts,
  equally,
  itemsGap,
  narrow,
  needsAcknowledgement,
  recalculate,
  rowErrors,
  savedItems,
  type EditableRow,
  type Session,
} from "./expense-row";
import { canActFor, today } from "./space-client";
import styles from "./expense-guide.module.css";

type Step = "gasto" | "personas" | "reparto";
type Asked = "amount" | "currency" | "spentOn" | "payerId";
type Progress = {
  started?: boolean;
  /** What each step said when it was confirmed: a change asks again. */
  confirmed: Partial<Record<Step, string>>;
};
const stepNames: Record<Step, string> = {
  gasto: "Gasto",
  personas: "Personas",
  reparto: "Reparto",
};
const months = "ene. feb. mar. abr. may. jun. jul. ago. set. oct. nov. dic.";
export function shortDate(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  const text = `${day} ${months.split(" ")[month - 1]}`;
  return year === Number(today().slice(0, 4)) ? text : `${text} ${year}`;
}
const realDate = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  value >= "2000-01-01" &&
  value <= "2100-12-31" &&
  Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
  new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
function dayBefore(value: string) {
  const date = new Date(value + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}
function missing(row: EditableRow, session: Session): Asked[] {
  const list: Asked[] = [];
  if ((signed(row.amountText) ?? 0n) <= 0n) list.push("amount");
  if (!row.currency) list.push("currency");
  if (!realDate(row.spentOn)) list.push("spentOn");
  if (
    !session.participants.some((person) => person.id === row.payerId) ||
    // What each one put is asked again when it stops adding up.
    (!list.includes("amount") &&
      payersProblem(row.payers, row.amountMinor, row.currency, (id) =>
        canActFor(session, id),
      ))
  )
    list.push("payerId");
  return list;
}
/** Everything needed to save it is there and adds up. */
export const guideReady = (row: EditableRow, session: Session) =>
  !missing(row, session).length &&
  !rowErrors(row, session).length &&
  itemsGap(row) === 0n &&
  // Otherwise the items would be left behind without saying so.
  (!row.draftItems.length ||
    !!savedItems(
      row,
      session.participants.map((person) => person.id),
    ));
const signature = (row: EditableRow, session: Session) => {
  const everyone = amongIds(row, session);
  return {
    gasto: JSON.stringify([
      row.description,
      row.what,
      row.spentOn,
      row.amountMinor,
      row.currency,
      row.draftItems.map(({ name, amount }) => [name, amount]),
    ]),
    personas: JSON.stringify([
      row.payerId,
      amongIds(row, session),
      ...(row.payers ? [row.payers] : []),
    ]),
    reparto: row.byItem
      ? JSON.stringify(
          row.draftItems.map((item) =>
            item.extra ? "extra" : itemPeople(item, everyone),
          ),
        )
      : row.custom
        ? JSON.stringify(row.splits)
        : JSON.stringify(row.beneficiaries),
  };
};
const numbers = ["", "un dato", "dos datos", "tres datos", "cuatro datos"];

export default function ExpenseGuide({
  rows,
  session,
  personal,
  loose,
  people,
  waiting,
  note,
  disabled,
  adding,
  invalid,
  extras,
  invite,
  onChange,
  onRemove,
  onAdd,
  onHint,
}: {
  /** The expenses still to be saved. */
  rows: EditableRow[];
  session: Session;
  personal: boolean;
  loose: boolean;
  /** How many took part in a one-off expense, with their optional names. */
  people?: ReactNode;
  /** That number is still being saved. */
  waiting: boolean;
  /** The last answer: on a phone the conversation is out of sight. */
  note: { text: string } | null;
  disabled: boolean;
  adding: boolean;
  invalid: boolean;
  extras?: ReactNode;
  /** Others can say their share themselves. */
  invite?: ReactNode;
  onChange: (row: EditableRow) => void;
  onRemove: (id: string) => void;
  onAdd: () => void;
  /** What to suggest to whoever prefers to write it. */
  onHint: (hint: string) => void;
}) {
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  /** One of several, opened to complete or change it. */
  const [opened, setOpened] = useState<string | null>(null);
  /** A finished step, opened again. */
  const [changing, setChanging] = useState<Step | null>(null);
  const [editing, setEditing] = useState(false);
  /** Amount of the item that was not read, to add it to the list. */
  const [lost, setLost] = useState("");
  /** Another way of sharing, instead of the one already chosen. */
  const [another, setAnother] = useState<"" | "choose" | "items" | "amounts">(
    "",
  );
  /** Expenses for which it was chosen to answer one by one. */
  const [single, setSingle] = useState<{ payer: string[]; split: string[] }>({
    payer: [],
    split: [],
  });
  /** Who paid, just answered for several: it can still be changed. */
  const [payers, setPayers] = useState<{
    ids: string[];
    value: string;
    back: boolean;
  } | null>(null);
  /** All the complete ones, not only the first. */
  const [whole, setWhole] = useState(false);
  const { files, tell } = useAttached();
  const box = useRef<HTMLDivElement>(null);
  const group = useId();
  const several = rows.length > 1;
  const row = several ? rows.find((value) => value.id === opened) : rows[0];
  const me = session.participantId;
  const name = (id: string) =>
    id === me
      ? "Tú"
      : (session.participants.find((person) => person.id === id)?.displayName ??
        "—");
  const titled = (value: EditableRow) => nameOf(value, session.hints);
  const inside = (id: string) => (id === me ? "tú" : name(id));

  const [answered, setAnswered] = useState<{
    note: typeof note;
    view: string;
  }>({ note: null, view: "" });
  /** Pressed while the people were still being saved. */
  const [wanted, setWanted] = useState(false);

  const steps: Step[] = personal ? ["gasto"] : ["gasto", "personas", "reparto"];
  const state = (row && progress[row.id]) || { confirmed: {} };
  const now = row ? signature(row, session) : null;
  /** The next step of an expense that nobody has confirmed. */
  function pendingStep(value: EditableRow): Step | undefined {
    const signed = signature(value, session);
    const { confirmed } = progress[value.id] ?? { confirmed: {} };
    // Said for all of them at once: each can still be opened and changed.
    if (
      several &&
      value.told.payer &&
      value.told.split &&
      (!loose || value.told.people) &&
      !value.byItem &&
      itemsGap(value) === 0n
    )
      return undefined;
    // Without items everything fits in one screen, except how many they were.
    const needed: Step[] = value.draftItems.length
      ? steps
      : several && single.split.includes(value.id)
        ? ["reparto"]
        : loose && !value.told.people
          ? ["personas"]
          : [];
    return needed.find((step) => confirmed[step] !== signed[step]);
  }
  /** With several one-off expenses, how many they were is asked only once. */
  const ask = several && loose && !row && !rows.some((v) => v.told.people);
  /** Bought twice, or the same receipt attached twice? */
  const twins =
    several && !row
      ? lookAlike(
          rows.map((value) => ({
            ...value,
            files: value.files ?? [],
            amount: value.amountText,
          })),
        )
          .flatMap((group) =>
            group.flatMap((one, at) =>
              group.slice(at + 1).map((other) => [one, other] as const),
            ),
          )
          .find(([one, other]) => !one.apart?.includes(other.id))
          ?.map((found) => rows.find((value) => value.id === found.id)!)
      : undefined;
  // What nobody said is asked once for all of them.
  const unsaid = (what: "payer" | "split") =>
    several && !row && !personal && !ask && !twins
      ? rows.filter(
          (value) => !value.told[what] && !single[what].includes(value.id),
        )
      : [];
  const unpaid = payers?.back
    ? rows.filter((value) => payers.ids.includes(value.id))
    : unsaid("payer");
  const unshared = unsaid("split");
  const question =
    unpaid.length > 1 ? "payer" : unshared.length > 1 ? "split" : "";
  const simple = !!row && !row.draftItems.length;
  const asked = row ? missing(row, session) : [];
  const confirmed = (step: Step) =>
    !!now && state.confirmed[step] === now[step];
  const pending = row && pendingStep(row);
  const gap = row ? itemsGap(row) : 0n;
  const broken =
    !!row && !simple && !!itemsProblem(row.draftItems, row.amountText, String);
  const told =
    !!row &&
    !simple &&
    !personal &&
    row.told.payer &&
    row.told.split &&
    (!loose || row.told.people);
  const step: Step | "missing" | "intro" | "summary" | "list" = !row
    ? "list"
    : asked.length
      ? "missing"
      : (changing ??
        (broken
          ? "gasto"
          : told && !state.started && pending === "gasto"
            ? "intro"
            : (pending ??
              (rowErrors(row, session).length ? "reparto" : "summary"))));
  const view = [
    row?.id ?? "",
    twins
      ? twins.map((value) => value.id).join()
      : ask
        ? "cuántos"
        : question || step,
    step === "gasto" ? editing || gap === null : "",
    step === "gasto" && broken,
    step === "reparto" ? another : "",
  ].join("/");
  if (note !== answered.note) {
    setAnswered({ note, view });
    // A message that says who pays what goes over the option being looked at.
    if (row?.byItem && row.told.split) setAnother("");
  }
  const hint =
    twins || question
      ? "O escríbelo"
      : ask || (step === "personas" && loose)
        ? "O escríbelo: «fuimos 8»"
        : step === "missing"
          ? "O escríbelo: «soles, hoy»"
          : step === "reparto"
            ? row?.draftItems.length
              ? "«El postre es de Hugo»"
              : "O explícalo con tus palabras"
            : "O dime qué cambiar";
  useEffect(() => {
    onHint(hint);
  }, [hint, onHint]);
  useEffect(() => {
    // The question that replaced the previous one.
    const title = box.current?.querySelector<HTMLElement>("h3");
    title?.setAttribute("tabindex", "-1");
    title?.focus({ preventScroll: true });
    box.current?.scrollIntoView({ block: "start" });
  }, [view]);

  const format = (minor: bigint) =>
    formatMoney(minor, (row?.currency || "PEN") as Currency);
  function update(id: string, values: Partial<Progress>) {
    setProgress((current) => ({
      ...current,
      [id]: { ...(current[id] ?? { confirmed: {} }), ...values },
    }));
  }
  /** Confirms a step with what the expense says after `next`. */
  function finish(done: Step, next: EditableRow) {
    if (next !== row) onChange(next);
    const before = (progress[next.id] ?? { confirmed: {} }).confirmed;
    update(next.id, {
      started: true,
      confirmed: { ...before, [done]: signature(next, session)[done] },
    });
    setChanging(null);
    setEditing(false);
    setLost("");
    setAnother("");
  }
  function peopleDone() {
    if (waiting) {
      setWanted(true);
      return;
    }
    if (row)
      finish("personas", {
        ...row,
        told: { ...row.told, payer: true, people: true },
      });
    else
      for (const value of rows)
        onChange({ ...value, told: { ...value.told, people: true } });
  }
  useEffect(() => {
    if (!wanted || waiting) return;
    const timer = setTimeout(() => {
      setWanted(false);
      peopleDone();
    });
    return () => clearTimeout(timer);
  });
  function reopen(done: Step) {
    setChanging(done);
    setEditing(done === "gasto" ? simple : done === "personas");
    setAnother("");
  }
  function leave() {
    setOpened(null);
    setChanging(null);
    setEditing(false);
    setAnother("");
  }
  const others = session.participants.filter(
    (person) => person.id !== me && canActFor(session, person.id),
  );
  /** What everybody but the payer has to put in. */
  const share = (value: EditableRow, ids: string[]) => {
    const payer = mainPayer(value);
    const parts = equalParts(ids, value.amountText, payer);
    const rest = parts.filter((part) => part.participantId !== payer);
    const [low = 0n, high = low] = [
      ...new Set((rest.length ? rest : parts).map((part) => part.amountMinor)),
    ]
      .map(BigInt)
      .sort((one, other) => (one < other ? -1 : 1));
    return low === high ? format(low) : `${format(low)} o ${money(high)}`;
  };
  const everyone = row ? amongIds(row, session) : [];

  function shares(value: EditableRow) {
    const groups: {
      ids: string[];
      low: bigint;
      high: bigint;
      paid: boolean;
    }[] = [];
    const list = value.splits
      .map((part) => ({
        id: part.participantId,
        amount: BigInt(part.amountMinor || "0"),
      }))
      .sort((one, other) =>
        one.amount === other.amount ? 0 : one.amount < other.amount ? -1 : 1,
      );
    for (const { id, amount } of list) {
      const last = groups.at(-1);
      const paid = id === mainPayer(value);
      // The odd cent does not make them different, unless it is the payer's.
      if (
        last &&
        amount - last.low <= (paid || last.paid ? last.high - last.low : 1n)
      ) {
        last.ids.push(id);
        last.high = amount;
        last.paid ||= paid;
      } else groups.push({ ids: [id], low: amount, high: amount, paid });
    }
    const items = value.byItem
      ? savedItems(
          value,
          session.participants.map((person) => person.id),
        )
      : undefined;
    const how = items
      ? itemSplit(items, mainPayer(value)).how
      : !value.custom && groups.length > 1
        ? "payer"
        : "exact";
    const grouped = groups.length <= 3 && groups.length < list.length;
    const order = [...list].sort(
      (one, other) =>
        session.participants.findIndex((person) => person.id === one.id) -
        session.participants.findIndex((person) => person.id === other.id),
    );
    order.sort((one, other) => Number(other.id === me) - Number(one.id === me));
    const each = order.map(({ id, amount }) => {
      const detail = items ? itemDetail(items, id, amount) : [];
      return (
        <li key={id}>
          {detail.length ? (
            <details open={!grouped && id === me}>
              <summary>
                <span>{name(id)}</span>
                <strong>{format(amount)}</strong>
              </summary>
              <ul className={styles.detail}>
                {detail.map((line, index) => (
                  <li key={index}>
                    <span>{line.name}</span>
                    <span>
                      {line.amountMinor < 0n
                        ? `-${money(-line.amountMinor)}`
                        : money(line.amountMinor)}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          ) : (
            <span className={styles.line}>
              <span>{name(id)}</span>
              <strong>{format(amount)}</strong>
            </span>
          )}
        </li>
      );
    });
    return (
      <>
        {grouped ? (
          <dl className={styles.rows}>
            {groups.map(({ ids, low, high }) => {
              const sorted = order
                .map((part) => part.id)
                .filter((id) => ids.includes(id));
              return (
                <div key={ids[0]}>
                  <dt>
                    {groups.length === 1
                      ? `Los ${ids.length}`
                      : ids.length <= 3
                        ? joinNames(
                            sorted.map((id, at) =>
                              at ? inside(id) : name(id),
                            ),
                          )
                        : `${name(sorted[0])} y ${ids.length - 1} más`}
                  </dt>
                  <dd>
                    {low === high
                      ? format(low)
                      : `${format(low)} o ${money(high)}`}
                    {ids.length > 1 ? " cada uno" : ""}
                  </dd>
                </div>
              );
            })}
          </dl>
        ) : (
          <ul className={styles.each}>{each}</ul>
        )}
        <dl className={styles.rows}>
          <div>
            <dt>Suma</dt>
            <dd>{format(list.reduce((sum, part) => sum + part.amount, 0n))}</dd>
          </div>
        </dl>
        {how === "rounded" || how === "payer" ? (
          <p className={styles.note}>
            {how === "payer"
              ? "Quien pagó asume la diferencia de céntimos, para que los demás paguen igual."
              : "Ajustado unos céntimos para que quienes consumieron lo mismo paguen igual."}
          </p>
        ) : null}
        {grouped && items ? (
          <details className={styles.more}>
            <summary>Ver qué paga cada persona</summary>
            <ul className={styles.each}>{each}</ul>
          </details>
        ) : null}
      </>
    );
  }
  const card = (children: ReactNode) => (
    <div className={styles.card}>{children}</div>
  );
  const doneLine = (step: Step) => {
    if (!row) return null;
    const [title, text] =
      step === "gasto"
        ? [
            titled(row),
            `${format(BigInt(row.amountMinor || "0"))} · ${shortDate(row.spentOn)}`,
          ]
        : [
            many(everyone.length, "persona", "personas"),
            whoPaid(row, name, me),
          ];
    return (
      <p className={styles.done}>
        <span>
          <strong>{title}</strong> · {text}
        </span>
        <button
          type="button"
          className={styles.link}
          disabled={disabled}
          aria-label={`Cambiar ${stepNames[step].toLowerCase()}`}
          onClick={() => reopen(step)}
        >
          Cambiar
        </button>
      </p>
    );
  };

  function screen(row: EditableRow) {
    if (step === "missing")
      return (
        <Missing
          key={row.id + asked.join()}
          row={row}
          asked={asked}
          session={session}
          name={name}
          others={others}
          several={
            several &&
            !pendingStep({ ...row, told: { ...row.told, payer: true } })
              ? rows.length
              : 0
          }
          disabled={disabled}
          onDone={(values) => {
            const next = recalculate(
              {
                ...row,
                ...values,
                told: {
                  ...row.told,
                  payer: row.told.payer || !!values.payerId,
                },
              },
              session,
            );
            onChange(next);
            // Back to the list, which says what else is missing.
            if (several && !pendingStep(next)) leave();
          }}
        />
      );
    if (step === "intro")
      return card(
        <>
          <h3>Entendí todo. Solo confírmalo</h3>
          <p>
            Ya completé cada paso con lo que me dijiste. Son {steps.length}{" "}
            pasos cortos.
          </p>
          <button
            type="button"
            className={styles.primary}
            disabled={disabled}
            onClick={() => update(row.id, { started: true })}
          >
            Empezar
          </button>
        </>,
      );
    if (step === "gasto") {
      const sum = draftTotal(row.draftItems);
      if (broken && !editing && gap !== null && gap !== 0n && sum !== null) {
        const size = gap < 0n ? -gap : gap;
        const more = gap > 0n;
        const extra = (label: string) =>
          onChange(
            recalculate(
              {
                ...row,
                draftItems: [
                  ...row.draftItems,
                  everyoneItem(label, `${more ? "" : "-"}${money(size)}`, true),
                ],
              },
              session,
            ),
          );
        const options: [string, string, () => void][] = [
          more
            ? [
                "Propina o servicio",
                "Se suma según lo que consumió cada uno",
                () => extra("Propina o servicio"),
              ]
            : [
                "Un descuento",
                "Se resta según lo que consumió cada uno",
                () => extra("Descuento"),
              ],
          more
            ? [
                "Falta un ítem",
                "Lo agregas a la lista",
                () => {
                  setLost(money(size));
                  setEditing(true);
                },
              ]
            : [
                "Sobra un ítem",
                "Lo quitas de la lista",
                () => setEditing(true),
              ],
          [
            "El total está mal",
            "Lo corriges",
            () => {
              setLost("");
              setEditing(true);
            },
          ],
        ];
        return card(
          <>
            <h3>Los ítems no suman el total</h3>
            <dl className={styles.rows}>
              <div>
                <dt>
                  Suma de{" "}
                  {row.draftItems.length === 1
                    ? "1 ítem"
                    : `los ${row.draftItems.length} ítems`}
                </dt>
                <dd>{format(sum)}</dd>
              </div>
              <div>
                <dt>Total pagado</dt>
                <dd>{format(BigInt(row.amountMinor || "0"))}</dd>
              </div>
              <div className={styles.rule}>
                <dt>Diferencia</dt>
                <dd>{format(size)}</dd>
              </div>
            </dl>
            <strong>¿Qué son esos {format(size)}?</strong>
            {options.map(([title, text, act]) => (
              <button
                key={title}
                type="button"
                className={styles.option}
                disabled={disabled}
                onClick={act}
              >
                <strong>{title}</strong>
                <span>{text}</span>
              </button>
            ))}
            <button
              type="button"
              className={styles.link}
              disabled={disabled}
              onClick={() =>
                onChange(
                  recalculate(
                    {
                      ...row,
                      draftItems: [],
                      byItem: false,
                      ...(row.byItem ? { parts: equally } : {}),
                    },
                    session,
                  ),
                )
              }
            >
              Seguir solo con el total, sin ítems
            </button>
          </>,
        );
      }
      return editing || broken ? (
        <EditExpense
          key={row.id}
          row={row}
          hints={session.hints}
          lost={lost}
          disabled={disabled}
          format={format}
          onCancel={
            broken || pending === "gasto" || changing
              ? broken && !editing
                ? undefined
                : () => {
                    setLost("");
                    setEditing(false);
                    if (simple) setChanging(null);
                  }
              : undefined
          }
          onDone={(values) => {
            const next = recalculate(
              {
                ...row,
                ...values,
                ...(values.draftItems.length || !row.byItem
                  ? {}
                  : { byItem: false, custom: false, parts: equally }),
              },
              session,
            );
            // Still wrong: the difference is asked about.
            if (itemsGap(next) === 0n) finish("gasto", next);
            else {
              onChange(next);
              setLost("");
              setEditing(false);
            }
          }}
        />
      ) : (
        card(
          <>
            <h3>
              {`Leí ${many(row.draftItems.length, "ítem. ¿Está bien?", "ítems. ¿Están bien?")}`}
            </h3>
            <p className={styles.line}>
              <strong>{titled(row)}</strong>
              <span>{shortDate(row.spentOn)}</span>
            </p>
            <ItemList items={row.draftItems} />
            <p className={`${styles.line} ${styles.total}`}>
              <strong>Total</strong>
              <strong>{format(BigInt(row.amountMinor || "0"))}</strong>
            </p>
            <p className={styles.ok}>
              <CheckIcon size={18} weight="bold" aria-hidden="true" />
              {`Los ${row.draftItems.length} ítems suman el total`}
            </p>
            <button
              type="button"
              className={styles.primary}
              disabled={disabled}
              onClick={() => finish("gasto", row)}
            >
              Sí, está bien
            </button>
            <button
              type="button"
              className={styles.secondary}
              disabled={disabled}
              onClick={() => setEditing(true)}
            >
              Corregir
            </button>
          </>,
        )
      );
    }
    if (step === "personas") {
      const sure =
        !editing &&
        row.told.payer &&
        (loose ? row.told.people : row.told.split);
      return (
        <>
          {doneLine("gasto")}
          {sure
            ? card(
                <>
                  <p>Según lo que me dijiste</p>
                  <h3>
                    {`Fueron ${everyone.length} y ${whoPaid(row, name, me)}. ¿Correcto?`}
                  </h3>
                  <PeopleTags ids={everyone} name={name} />
                  <button
                    type="button"
                    className={styles.primary}
                    disabled={disabled}
                    onClick={() => finish("personas", row)}
                  >
                    Sí, está bien
                  </button>
                  <button
                    type="button"
                    className={styles.secondary}
                    disabled={disabled}
                    onClick={() => setEditing(true)}
                  >
                    Corregir
                  </button>
                </>,
              )
            : card(
                <>
                  {loose ? (
                    <>
                      <h3>¿Cuántos fueron?</h3>
                      {people}
                    </>
                  ) : (
                    <>
                      <h3>¿Quiénes participaron?</h3>
                      <PeopleChips
                        everyone={session.participants.map(
                          (person) => person.id,
                        )}
                        chosen={everyone}
                        name={name}
                        disabled={disabled}
                        onChange={(ids) => {
                          // At least one person takes part.
                          if (ids.length) onChange(narrow(row, session, ids));
                        }}
                      />
                    </>
                  )}
                  <Payer
                    group={`${group}-pago`}
                    me={me}
                    others={others}
                    value={row}
                    several={{ session, row }}
                    name={name}
                    disabled={disabled}
                    onChange={({ payerId, payers }) =>
                      onChange(
                        recalculate({ ...row, payerId, payers }, session),
                      )
                    }
                  />
                  <button
                    type="button"
                    className={styles.primary}
                    disabled={disabled || asked.length > 0}
                    onClick={peopleDone}
                  >
                    Continuar
                  </button>
                </>,
              )}
        </>
      );
    }
    if (step === "reparto") {
      const mode =
        another ||
        (row.byItem
          ? "items"
          : !row.beneficiaries.length || (!row.told.split && !changing)
            ? "choose"
            : row.custom
              ? "amounts"
              : changing
                ? "choose"
                : "equal");
      const other = (
        <button
          type="button"
          className={styles.link}
          disabled={disabled}
          onClick={() => setAnother("choose")}
        >
          Elegir otra forma de reparto
        </button>
      );
      const split = (values: Partial<EditableRow>) =>
        recalculate(
          { ...row, told: { ...row.told, split: true }, ...values },
          session,
        );
      const equal = { byItem: false, custom: false, parts: equally };
      if (mode === "items") {
        const own = row.draftItems.flatMap((item, at) =>
          item.extra ? [] : [at],
        );
        const marks = own.filter((at) => row.draftItems[at].marked);
        const untouched = row.draftItems.every(
          (item) => item.who === "EVERYONE",
        );
        const sure = row.told.split && !another && !changing;
        const ready = row.draftItems.every(
          (item) => item.extra || itemPeople(item, everyone).length,
        );
        return card(
          <ItemPayers
            key={row.id}
            items={row.draftItems}
            everyone={everyone}
            name={name}
            format={format}
            disabled={disabled}
            title={
              sure ? "¿Cada ítem está bien asignado?" : "¿Quién paga cada ítem?"
            }
            note={`${
              sure
                ? "Lo completé con lo que me dijiste."
                : untouched
                  ? `Por ahora todos son de los ${everyone.length}.`
                  : ""
            } Toca un ítem para elegir sus personas, o escríbeme quién consumió qué.${
              untouched && marks.length
                ? ` ${marks.length === 1 ? "Hay uno señalado" : `Hay ${marks.length} señalados`} en tu boleta: revísalos.`
                : ""
            }`.trim()}
            first={untouched ? (marks[0] ?? own[0]) : null}
            onChange={(draftItems) =>
              onChange(split({ draftItems, byItem: true, parts: undefined }))
            }
          >
            <button
              type="button"
              className={styles.primary}
              disabled={disabled || !ready}
              onClick={() =>
                finish("reparto", split({ byItem: true, parts: undefined }))
              }
            >
              {sure ? "Sí, está bien" : "Continuar"}
            </button>
            {ready ? null : <p>Falta elegir quién paga algún ítem.</p>}
            {other}
          </ItemPayers>,
        );
      }
      if (mode === "amounts")
        return card(
          <Amounts
            key={row.id}
            row={row}
            everyone={everyone}
            name={name}
            format={format}
            disabled={disabled}
            onDone={(customAmounts) =>
              finish(
                "reparto",
                split({
                  byItem: false,
                  parts: undefined,
                  custom: true,
                  beneficiaries: Object.keys(customAmounts),
                  customAmounts,
                }),
              )
            }
          >
            {other}
          </Amounts>,
        );
      if (mode === "equal")
        return card(
          <>
            <h3>Se reparte en partes iguales. ¿Correcto?</h3>
            {shares(row)}
            <button
              type="button"
              className={styles.primary}
              disabled={disabled}
              onClick={() => finish("reparto", row)}
            >
              Sí, está bien
            </button>
            {other}
          </>,
        );
      return (
        <>
          {doneLine("gasto")}
          {doneLine("personas")}
          <h3>¿Cómo lo repartimos?</h3>
          <button
            type="button"
            className={styles.option}
            disabled={disabled}
            onClick={() => finish("reparto", split(equal))}
          >
            <strong>En partes iguales</strong>
            <span>
              {share(row, everyone)}
              {everyone.length > 1 ? " cada uno" : ""}
            </span>
          </button>
          {simple ? null : (
            <button
              type="button"
              className={styles.option}
              disabled={disabled}
              onClick={() => setAnother("items")}
            >
              <strong>Por ítem</strong>
              <span>Eliges quiénes pagan cada ítem</span>
            </button>
          )}
          <button
            type="button"
            className={styles.option}
            disabled={disabled}
            onClick={() => setAnother("amounts")}
          >
            <strong>Cada uno con su monto</strong>
            <span>Escribes cuánto le toca a cada persona</span>
          </button>
        </>
      );
    }
    return summary(row);
  }

  function summary(row: EditableRow) {
    const count = everyone.length;
    const guess = (said: boolean) =>
      said ? null : (
        <p className={styles.guess}>No lo dijiste, así que lo supuse.</p>
      );
    const section = (step: Step, content: ReactNode) => (
      <section>
        <div className={styles.line}>
          <h4>{stepNames[step]}</h4>
          <button
            type="button"
            className={styles.link}
            disabled={disabled}
            aria-label={`Cambiar ${stepNames[step].toLowerCase()}`}
            onClick={() => reopen(step)}
          >
            Cambiar
          </button>
        </div>
        {content}
      </section>
    );
    return (
      <>
        <h3>
          {several
            ? "Revisa este gasto"
            : simple && !state.started
              ? "Listo. ¿Lo agrego así?"
              : "Todo listo. Revisa y agrega"}
        </h3>
        <div className={`${styles.card} ${styles.summary}`}>
          <p className={styles.line}>
            <strong>{titled(row)}</strong>
            <strong className={styles.amount}>
              {format(BigInt(row.amountMinor || "0"))}
            </strong>
          </p>
          {section(
            "gasto",
            <dl className={styles.rows}>
              <div>
                <dt>Fecha</dt>
                <dd>{shortDate(row.spentOn)}</dd>
              </div>
              {row.place?.trim() ? (
                <div>
                  <dt>Lugar{row.placeFound ? " (sugerido)" : ""}</dt>
                  <dd>{row.place}</dd>
                </div>
              ) : null}
              {row.draftItems.length ? (
                <div>
                  <dt>Ítems</dt>
                  <dd>{row.draftItems.length}</dd>
                </div>
              ) : null}
            </dl>,
          )}
          <PlaceQuestion
            details={row}
            hints={session.hints ?? []}
            disabled={disabled}
            onChange={(values) => onChange({ ...row, ...values })}
          />
          <BankData bank={row.bank} />
          {personal ? null : (
            <>
              {section(
                "personas",
                <>
                  <dl className={styles.rows}>
                    <div>
                      <dt>
                        {count <= 4
                          ? joinNames(
                              everyone.map((id, at) =>
                                at ? inside(id) : name(id),
                              ),
                            )
                          : `${count} personas`}
                      </dt>
                      <dd>{whoPaid(row, name, me).replace(/^p/, "P")}</dd>
                    </div>
                  </dl>
                  {guess(row.told.payer)}
                </>,
              )}
              {section(
                "reparto",
                <>
                  {row.payers && row.currency ? (
                    <WhoOwes
                      expense={row}
                      currency={row.currency}
                      me={me}
                      name={name}
                      order={session.participants.map((person) => person.id)}
                    />
                  ) : (
                    shares(row)
                  )}
                  {guess(
                    row.told.split || state.confirmed.reparto === now?.reparto,
                  )}
                </>,
              )}
            </>
          )}
        </div>
        {needsAcknowledgement(row) ? (
          <Acknowledgement
            row={row}
            label="gasto"
            onChange={(values) => onChange({ ...row, ...values })}
          />
        ) : null}
        {several ? (
          <>
            <button
              type="button"
              className={styles.primary}
              disabled={disabled}
              onClick={leave}
            >
              Listo, ver los {rows.length}
            </button>
            <button
              type="button"
              className={styles.link}
              disabled={disabled}
              onClick={() => {
                leave();
                onRemove(row.id);
              }}
            >
              Quitar este gasto
            </button>
          </>
        ) : (
          add(1)
        )}
        {several ? null : extras}
      </>
    );
  }
  const add = (count: number) => (
    <div className={styles.add}>
      <button
        type="button"
        className={styles.primary}
        disabled={
          disabled ||
          waiting ||
          invalid ||
          rows.some((row) => !guideReady(row, session))
        }
        onClick={onAdd}
      >
        {adding
          ? "Agregando…"
          : count === 1
            ? "Agregar gasto"
            : `Agregar los ${count} gastos`}
      </button>
      <p>
        Aún no {count === 1 ? "está guardado" : "están guardados"}. Se{" "}
        {count === 1 ? "guarda" : "guardan"} al pulsar «
        {count === 1 ? "Agregar gasto" : `Agregar los ${count} gastos`}».
      </p>
    </div>
  );
  const line = (value: EditableRow) => {
    const ready = guideReady(value, session) && !pendingStep(value);
    const ask = missing(value, session);
    const what: Record<Asked, string> = {
      amount: "el importe",
      currency: "la moneda",
      spentOn: "la fecha",
      payerId: "quién pagó",
    };
    const people = amongIds(value, session);
    const status = !ready
      ? ask.length
        ? `Falta ${joinNames(ask.map((key) => what[key]))}`
        : itemsGap(value) !== 0n
          ? "Los ítems no suman el total"
          : guideReady(value, session)
            ? `Falta revisar sus ${many(value.draftItems.length, "ítem", "ítems")}`
            : "Falta completar el reparto"
      : [
          shortDate(value.spentOn),
          ...(personal
            ? []
            : [
                whoPaid(value, name, me),
                value.byItem
                  ? "por ítem"
                  : value.custom
                    ? "con montos distintos"
                    : value.beneficiaries.length === people.length &&
                        !value.among
                      ? `entre los ${people.length}`
                      : joinNames(value.beneficiaries.map(name)),
              ]),
        ].join(" · ");
    return (
      <li key={value.id}>
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpened(value.id)}
        >
          <span className={styles.dot} data-done={ready}>
            {ready ? (
              <CheckIcon size={16} weight="bold" aria-hidden="true" />
            ) : (
              <WarningIcon size={16} weight="bold" aria-hidden="true" />
            )}
          </span>
          <span>
            <strong>{titled(value)}</strong>
            <span data-missing={!ready}>{status}</span>
          </span>
          <span>
            {value.amountMinor && value.currency
              ? formatMoney(BigInt(value.amountMinor), value.currency)
              : value.amountText || "—"}
          </span>
        </button>
        {ready && needsAcknowledgement(value) ? (
          <Acknowledgement
            row={value}
            label={`gasto «${titled(value)}»`}
            onChange={(values) => onChange({ ...value, ...values })}
          />
        ) : null}
      </li>
    );
  };
  function list() {
    const lacking = rows.filter(
      (value) => !guideReady(value, session) || pendingStep(value),
    );
    const next = lacking[0];
    // What needs attention goes first and is always in sight.
    const first = rows.filter(
      (value) => lacking.includes(value) || needsAcknowledgement(value),
    );
    const rest = rows.filter((value) => !first.includes(value));
    const short = first.length ? 3 : 5;
    const shown =
      whole || rest.length <= short + 2 ? rest : rest.slice(0, short);
    return card(
      <>
        <h3>
          {rows.length} gastos
          {lacking.length
            ? `. ${lacking.length === 1 ? "A uno le falta" : `A ${lacking.length} les falta`} algo`
            : " listos"}
        </h3>
        {first.length ? (
          <ul className={styles.expenses}>{first.map(line)}</ul>
        ) : null}
        {first.length && rest.length ? (
          <p>{many(rest.length, "completo", "completos")}</p>
        ) : null}
        {shown.length ? (
          <ul className={styles.expenses}>{shown.map(line)}</ul>
        ) : null}
        {shown.length < rest.length ? (
          <button
            type="button"
            className={styles.link}
            onClick={() => setWhole(true)}
          >
            Ver los {rest.length - shown.length} restantes
          </button>
        ) : null}
        {next ? (
          <button
            type="button"
            className={styles.primary}
            disabled={disabled}
            onClick={() => setOpened(next.id)}
          >
            Completar «{titled(next)}»
          </button>
        ) : (
          add(rows.length)
        )}
        <p>Toca un gasto para cambiarlo.</p>
        {extras}
      </>,
    );
  }
  /** The same receipt attached twice, or two purchases that look alike. */
  function twice([one, other]: EditableRow[]) {
    const same =
      titled(one).toLocaleLowerCase("es") ===
      titled(other).toLocaleLowerCase("es");
    const face = (value: EditableRow) => {
      const file = files.find((item) => value.files?.includes(item.n));
      return (
        <li key={value.id}>
          {file ? <Thumbnail file={file} /> : null}
          <strong>{titled(value)}</strong>
          <span>
            {shortDate(value.spentOn)} ·{" "}
            {value.amountMinor && value.currency
              ? formatMoney(BigInt(value.amountMinor), value.currency)
              : value.amountText}
          </span>
          {file ? (
            <span className={styles.label}>{fileLabel(file)}</span>
          ) : null}
        </li>
      );
    };
    return card(
      <>
        <h3>¿Son el mismo gasto?</h3>
        <ul className={styles.twins}>
          {face(one)}
          {face(other)}
        </ul>
        <p>
          {same
            ? "Tienen el mismo nombre, fecha e importe."
            : "Tienen la misma fecha e importe."}
        </p>
        <button
          type="button"
          className={styles.primary}
          disabled={disabled}
          onClick={() => {
            // The one that was read with more detail stays.
            const [kept, left] =
              other.draftItems.length > one.draftItems.length
                ? [other, one]
                : [one, other];
            onChange({
              ...kept,
              files: [...(kept.files ?? []), ...(left.files ?? [])],
            });
            onRemove(left.id);
          }}
        >
          Sí, dejar uno solo
        </button>
        <button
          type="button"
          className={styles.secondary}
          disabled={disabled}
          onClick={() => {
            onChange({ ...one, apart: [...(one.apart ?? []), other.id] });
            onChange({ ...other, apart: [...(other.apart ?? []), one.id] });
          }}
        >
          No, son dos compras
        </button>
      </>,
    );
  }
  const at =
    step === "summary"
      ? steps.length
      : step === "missing" || step === "intro" || step === "list"
        ? 0
        : steps.indexOf(step);
  return (
    <div ref={box} className={styles.guide}>
      {row && step !== "intro" && steps.length > 1 ? (
        <ol className={styles.steps} aria-label="Avance">
          {steps.map((value, index) => {
            const done =
              index !== at &&
              (step === "summary" || confirmed(value) || index < at);
            const dot = (
              <>
                <span className={styles.dot} data-done={done}>
                  {done ? (
                    <CheckIcon size={16} weight="bold" aria-hidden="true" />
                  ) : (
                    index + 1
                  )}
                </span>
                {stepNames[value]}
              </>
            );
            return (
              <li key={value} aria-current={index === at ? "step" : undefined}>
                {done ? (
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={`${stepNames[value]}, listo. Cambiar`}
                    onClick={() => reopen(value)}
                  >
                    {dot}
                  </button>
                ) : (
                  <span>{dot}</span>
                )}
              </li>
            );
          })}
        </ol>
      ) : null}
      {note && answered.view === view ? (
        <p className={`${styles.note} ${styles.phone}`}>{note.text}</p>
      ) : null}
      {row?.notes.length ? (
        <ul className={styles.warn}>
          {row.notes.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      ) : null}
      {row ? (
        screen(row)
      ) : twins ? (
        twice(twins)
      ) : question === "payer" ? (
        <WhoPaid
          key={unpaid.map((value) => value.id).join()}
          count={unpaid.length}
          total={rows.length}
          me={me}
          others={others}
          name={name}
          value={payers?.back ? payers.value : ""}
          disabled={disabled}
          onDone={(payerId) => {
            const ids = unpaid.map((value) => value.id);
            for (const value of unpaid)
              onChange(
                recalculate(
                  {
                    ...value,
                    payerId,
                    payers: undefined,
                    told: { ...value.told, payer: !!payerId },
                  },
                  session,
                ),
              );
            setSingle((current) => ({
              ...current,
              payer: payerId
                ? current.payer.filter((id) => !ids.includes(id))
                : [...new Set([...current.payer, ...ids])],
            }));
            setPayers({ ids, value: payerId || "each", back: false });
            tell(
              payerId === me
                ? "Los pagué yo"
                : payerId
                  ? `Los pagó ${name(payerId)}`
                  : "Los pagaron distintas personas",
            );
          }}
        />
      ) : question === "split" ? (
        <AmongWhom
          key={unshared.map((value) => value.id).join()}
          count={unshared.length}
          total={rows.length}
          everyone={session.participants.map((person) => person.id)}
          fixed={loose}
          name={name}
          disabled={disabled}
          onBack={
            payers ? () => setPayers({ ...payers, back: true }) : undefined
          }
          onDone={(ids) => {
            const each = unshared.map((value) => value.id);
            if (ids)
              for (const value of unshared)
                onChange(
                  narrow(
                    {
                      ...value,
                      byItem: false,
                      custom: false,
                      parts: equally,
                      told: { ...value.told, split: true },
                    },
                    session,
                    ids,
                  ),
                );
            else
              setSingle((current) => ({
                ...current,
                split: [...current.split, ...each],
              }));
            setPayers(null);
            tell(
              !ids
                ? "El reparto lo decido en cada gasto"
                : ids.length === session.participants.length
                  ? "Entre todos, en partes iguales"
                  : `En partes iguales entre ${joinNames(ids.map((id) => (id === me ? "yo" : name(id))))}`,
            );
          }}
        />
      ) : ask ? (
        card(
          <>
            <h3>¿Cuántos fueron?</h3>
            {people}
            <button
              type="button"
              className={styles.primary}
              disabled={disabled}
              onClick={peopleDone}
            >
              Continuar
            </button>
          </>,
        )
      ) : (
        list()
      )}
      {row && step !== "missing" && step !== "gasto" ? invite : null}
      {several && row && step !== "summary" ? (
        <button
          type="button"
          className={styles.link}
          disabled={disabled}
          onClick={leave}
        >
          Volver a los {rows.length} gastos
        </button>
      ) : null}
    </div>
  );
}

function PeopleTags({
  ids,
  name,
}: {
  ids: string[];
  name: (id: string) => string;
}) {
  const unnamed = ids.filter((id) => /^Persona \d+$/.test(name(id)));
  return (
    <ul className={styles.tags}>
      {ids
        .filter((id) => !unnamed.includes(id))
        .map((id) => (
          <li key={id}>{name(id)}</li>
        ))}
      {unnamed.length ? <li>{unnamed.length} sin nombre</li> : null}
    </ul>
  );
}
type People = Session["participants"];
const bulk = (count: number, total: number) =>
  count === total ? `los ${count}` : `estos ${count}`;
function WhoPaid({
  count,
  total,
  me,
  others,
  name,
  value,
  disabled,
  onDone,
}: {
  count: number;
  total: number;
  me: string | null;
  others: People;
  name: (id: string) => string;
  /** What was answered before going back. */
  value: string;
  disabled: boolean;
  /** Empty: each one is answered on its own. */
  onDone: (id: string) => void;
}) {
  const [chosen, setChosen] = useState(value || me || "");
  const group = useId();
  const title = useId();
  return (
    <div className={styles.card}>
      <h3 id={title}>
        {count === total
          ? `Encontré ${count} gastos. ¿Quién los pagó?`
          : `¿Quién pagó ${count} de los ${total} gastos?`}
      </h3>
      <p>
        No está dicho en ninguno. Tu respuesta vale para {bulk(count, total)} y
        luego puedes cambiar cualquiera.
      </p>
      <div role="radiogroup" aria-labelledby={title} className={styles.choices}>
        {[
          ...(me ? [[me, "Yo"]] : []),
          ...others.map((person) => [person.id, name(person.id)]),
          ["each", "Los pagaron distintas personas"],
        ].map(([id, text]) => (
          <label key={id} data-on={chosen === id}>
            <input
              type="radio"
              name={group}
              checked={chosen === id}
              disabled={disabled}
              onChange={() => setChosen(id)}
            />
            {text}
          </label>
        ))}
      </div>
      <button
        type="button"
        className={styles.primary}
        disabled={disabled || !chosen}
        onClick={() => onDone(chosen === "each" ? "" : chosen)}
      >
        Continuar
      </button>
    </div>
  );
}
function AmongWhom({
  count,
  total,
  everyone,
  fixed,
  name,
  disabled,
  onBack,
  onDone,
}: {
  count: number;
  total: number;
  everyone: string[];
  /** Who took part was already answered. */
  fixed: boolean;
  name: (id: string) => string;
  disabled: boolean;
  onBack?: () => void;
  /** Null: each one is answered on its own. */
  onDone: (ids: string[] | null) => void;
}) {
  const [chosen, setChosen] = useState<"all" | "some" | "each">("all");
  const [ids, setIds] = useState(everyone);
  const group = useId();
  const title = useId();
  return (
    <div className={styles.card}>
      <h3 id={title}>¿Entre quiénes se reparten?</h3>
      <p>Vale para {bulk(count, total)} gastos.</p>
      <div role="radiogroup" aria-labelledby={title} className={styles.choices}>
        {(
          [
            ["all", "Entre todos, en partes iguales"],
            ["some", "Elegir a las personas"],
            ["each", "Decidir en cada gasto"],
          ] as const
        )
          .filter(([id]) => id !== "some" || !fixed)
          .map(([id, text]) => (
            <label key={id} data-on={chosen === id}>
              <input
                type="radio"
                name={group}
                checked={chosen === id}
                disabled={disabled}
                onChange={() => setChosen(id)}
              />
              {text}
            </label>
          ))}
      </div>
      {chosen === "some" ? (
        <PeopleChips
          everyone={everyone}
          chosen={ids}
          name={name}
          disabled={disabled}
          onChange={setIds}
        />
      ) : null}
      <button
        type="button"
        className={styles.primary}
        disabled={disabled || (chosen === "some" && !ids.length)}
        onClick={() =>
          onDone(chosen === "each" ? null : chosen === "all" ? everyone : ids)
        }
      >
        Ver los {total} gastos
      </button>
      {onBack ? (
        <button
          type="button"
          className={styles.link}
          disabled={disabled}
          onClick={onBack}
        >
          Volver
        </button>
      ) : null}
    </div>
  );
}
function Payer({
  group,
  me,
  others,
  value: { payerId: value, payers },
  several,
  name,
  disabled,
  onChange,
}: {
  group: string;
  me: string | null;
  others: People;
  value: PaidValue;
  several: {
    session: Session;
    row: Pick<EditableRow, "amountMinor" | "currency">;
  };
  name: (id: string) => string;
  disabled: boolean;
  onChange: (value: PaidValue) => void;
}) {
  const [other, setOther] = useState(!me || (!!value && value !== me));
  const [many, setMany] = useState(!!payers);
  const { session, row } = several;
  if (many)
    return (
      <PayersPanel
        people={session.participants}
        me={me}
        canAct={(id) => canActFor(session, id)}
        value={{ payerId: value, payers }}
        total={row.amountMinor}
        currency={row.currency}
        disabled={disabled}
        onChange={(next) => {
          if (!next.payers) {
            setMany(false);
            setOther(!me || next.payerId !== me);
          }
          onChange(next);
        }}
      />
    );
  return (
    <fieldset className={styles.question}>
      <legend>¿Quién pagó?</legend>
      {me ? (
        <div className={styles.chips}>
          <Chip
            type="radio"
            name={group}
            checked={!other && value === me}
            disabled={disabled}
            onChange={() => {
              setOther(false);
              onChange({ payerId: me });
            }}
          >
            Yo
          </Chip>
          {others.length ? (
            <Chip
              type="radio"
              name={group}
              checked={other}
              disabled={disabled}
              onChange={() => {
                setOther(true);
                onChange({
                  payerId: others.length === 1 ? others[0].id : "",
                });
              }}
            >
              Otra persona
            </Chip>
          ) : null}
          {session.participants.length > 1 ? (
            <Chip
              type="radio"
              name={group}
              checked={false}
              disabled={disabled}
              onChange={() => setMany(true)}
            >
              Varias personas
            </Chip>
          ) : null}
        </div>
      ) : null}
      {me && !others.length ? (
        <p>
          Si pagó solo otra persona del espacio, ella debe registrar el gasto.
        </p>
      ) : null}
      {other ? (
        <select
          aria-label="Persona que pagó"
          value={value}
          disabled={disabled}
          onChange={(event) => onChange({ payerId: event.target.value })}
        >
          <option value="">Elige quién pagó</option>
          {others.map((person) => (
            <option key={person.id} value={person.id}>
              {name(person.id)}
            </option>
          ))}
        </select>
      ) : null}
    </fieldset>
  );
}

const minorOf = (text: string) => {
  const value = signed(text);
  return value !== null && value > 0n ? value.toString() : "";
};
/** Only what is missing, without choosing anything beforehand. */
function Missing({
  row,
  asked,
  session,
  name,
  others,
  several,
  disabled,
  onDone,
}: {
  row: EditableRow;
  asked: Asked[];
  session: Session;
  name: (id: string) => string;
  others: People;
  several: number;
  disabled: boolean;
  onDone: (values: Partial<EditableRow>) => void;
}) {
  const id = useId();
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<Currency | "">("");
  const [day, setDay] = useState<"" | "today" | "yesterday" | "other">("");
  const [date, setDate] = useState("");
  const [paid, setPaid] = useState<PaidValue>({
    payerId: "",
    ...(row.payers ? { payerId: row.payerId, payers: row.payers } : {}),
  });
  const { payerId, payers } = paid;
  const total = asked.includes("amount") ? amount : row.amountText;
  const spentOn =
    day === "today"
      ? today()
      : day === "yesterday"
        ? dayBefore(today())
        : day === "other"
          ? date
          : "";
  const values: Record<Asked, string> = {
    amount: (signed(amount) ?? 0n) > 0n ? amount.trim() : "",
    currency,
    spentOn: realDate(spentOn) ? spentOn : "",
    payerId: payersProblem(
      payers,
      minorOf(total),
      row.currency || currency,
      (id) => canActFor(session, id),
    )
      ? ""
      : payerId,
  };
  const words: Record<Asked, [string, string]> = {
    amount: ["escribe", "el importe"],
    currency: ["elige", "la moneda"],
    spentOn: ["elige", "la fecha"],
    payerId: ["elige", "quién pagó"],
  };
  const left = asked.filter((key) => !values[key]);
  const known = [
    nameOf(row, session.hints),
    asked.includes("amount")
      ? ""
      : row.currency
        ? formatMoney(parseMoney(row.amountText.trim()), row.currency)
        : row.amountText,
  ].filter(Boolean);
  return (
    <form
      className={styles.card}
      onSubmit={(event) => {
        event.preventDefault();
        if (left.length) return;
        onDone({
          ...(asked.includes("amount") ? { amountText: values.amount } : {}),
          ...(asked.includes("currency") && currency ? { currency } : {}),
          ...(asked.includes("spentOn") ? { spentOn: values.spentOn } : {}),
          ...(asked.includes("payerId")
            ? { payerId, payers, told: { ...row.told, payer: true } }
            : {}),
        });
      }}
    >
      {known.length ? <p>{known.join(" · ")}</p> : null}
      <h3>
        {asked.length === 1 ? "Me falta" : "Me faltan"} {numbers[asked.length]}
      </h3>
      {asked.includes("amount") ? (
        <label className={styles.question}>
          ¿Cuánto fue en total?
          <input
            value={amount}
            inputMode="decimal"
            maxLength={15}
            onChange={(event) => setAmount(event.target.value)}
          />
        </label>
      ) : null}
      {asked.includes("currency") ? (
        <fieldset className={styles.question}>
          <legend>¿En qué moneda?</legend>
          <div className={styles.chips}>
            {(
              [
                ["PEN", "Soles"],
                ["USD", "Dólares"],
              ] as const
            ).map(([value, label]) => (
              <Chip
                key={value}
                type="radio"
                name={`${id}-moneda`}
                checked={currency === value}
                onChange={() => setCurrency(value)}
              >
                {label}
              </Chip>
            ))}
          </div>
        </fieldset>
      ) : null}
      {asked.includes("spentOn") ? (
        <fieldset className={styles.question}>
          <legend>¿Cuándo fue?</legend>
          <div className={styles.chips}>
            {(
              [
                ["today", "Hoy"],
                ["yesterday", "Ayer"],
                ["other", "Otra fecha"],
              ] as const
            ).map(([value, label]) => (
              <Chip
                key={value}
                type="radio"
                name={`${id}-dia`}
                checked={day === value}
                onChange={() => setDay(value)}
              >
                {label}
              </Chip>
            ))}
          </div>
          {day === "other" ? (
            <input
              type="date"
              aria-label="Fecha del gasto"
              min="2000-01-01"
              max="2100-12-31"
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          ) : null}
        </fieldset>
      ) : null}
      {asked.includes("payerId") ? (
        <Payer
          group={`${id}-pago`}
          me={session.participantId}
          others={others}
          value={paid}
          several={{
            session,
            row: {
              amountMinor: minorOf(total),
              currency: row.currency || currency,
            },
          }}
          name={name}
          disabled={disabled}
          onChange={setPaid}
        />
      ) : null}
      <button
        className={styles.primary}
        disabled={disabled || left.length > 0}
        aria-describedby={`${id}-falta`}
      >
        {several ? `Listo, ver los ${several}` : "Continuar"}
      </button>
      <p id={`${id}-falta`}>
        {left.length
          ? `Para continuar, ${joinNames(
              ["escribe", "elige"].flatMap((verb) => {
                const list = left.filter((key) => words[key][0] === verb);
                return list.length
                  ? `${verb} ${joinNames(list.map((key) => words[key][1]))}`
                  : [];
              }),
            )}.`
          : ""}
      </p>
    </form>
  );
}

function EditExpense({
  row,
  hints,
  lost,
  disabled,
  format,
  onCancel,
  onDone,
}: {
  row: EditableRow;
  hints?: Session["hints"];
  lost: string;
  disabled: boolean;
  format: (minor: bigint) => string;
  onCancel?: () => void;
  onDone: (values: {
    description: string;
    place?: string;
    placeFound?: boolean;
    noPlace?: boolean;
    bank?: Details["bank"];
    spentOn: string;
    amountText: string;
    currency: Currency;
    draftItems: DraftItem[];
  }) => void;
}) {
  const [details, setDetails] = useState<
    Pick<Details, "description" | "place" | "placeFound" | "noPlace" | "bank">
  >(() => ({
    description: row.description,
    place: row.place,
    placeFound: row.placeFound,
    noPlace: row.noPlace,
    bank: row.bank,
  }));
  const describe = (values: Partial<Details>) =>
    setDetails((current) => ({ ...current, ...values }));
  const [amount, setAmount] = useState(row.amountText);
  const [currency, setCurrency] = useState(row.currency as Currency);
  const [date, setDate] = useState(row.spentOn);
  const [items, setItems] = useState(() =>
    lost ? [...row.draftItems, everyoneItem("", lost)] : row.draftItems,
  );
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!lost) return;
    // After the heading of the step takes the focus.
    const timer = setTimeout(() =>
      form.current
        ?.querySelector<HTMLElement>(
          `[aria-label="Ítem ${row.draftItems.length + 1}"]`,
        )
        ?.focus(),
    );
    return () => clearTimeout(timer);
  }, [lost, row.draftItems.length]);
  const problem =
    (signed(amount) ?? 0n) <= 0n
      ? "Escribe el total con hasta dos decimales."
      : !realDate(date)
        ? "Elige una fecha válida."
        : itemsProblem(items, amount, format);
  return (
    <form
      ref={form}
      className={styles.card}
      onSubmit={(event) => {
        event.preventDefault();
        if (problem) return;
        onDone({
          ...details,
          description: details.description.trim(),
          spentOn: date,
          amountText: amount.trim(),
          currency,
          draftItems: items,
        });
      }}
    >
      <h3>
        {row.draftItems.length ? "Corrige los ítems" : "Corrige el gasto"}
      </h3>
      {row.draftItems.length ? (
        <ItemFields items={items} disabled={disabled} onChange={setItems} />
      ) : null}
      <div className={styles.fields}>
        <label>
          Total
          <input
            value={amount}
            inputMode="decimal"
            maxLength={15}
            onChange={(event) => setAmount(event.target.value)}
          />
        </label>
        <label>
          Moneda
          <select
            value={currency}
            onChange={(event) => setCurrency(event.target.value as Currency)}
          >
            <option value="PEN">Soles</option>
            <option value="USD">Dólares</option>
          </select>
        </label>
        <DetailsFields
          details={{ ...details, what: row.what, spentOn: date }}
          hints={hints}
          onChange={describe}
        />
        <label>
          Fecha
          <input
            type="date"
            min="2000-01-01"
            max="2100-12-31"
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </label>
      </div>
      <BankData bank={details.bank} onChange={(bank) => describe({ bank })} />
      <p role="status" className={problem ? styles.warn : styles.ok}>
        {problem ||
          (items.length ? `Los ${items.length} ítems suman el total.` : "")}
      </p>
      <button className={styles.primary} disabled={disabled || !!problem}>
        Listo
      </button>
      {onCancel ? (
        <button
          type="button"
          className={styles.secondary}
          disabled={disabled}
          onClick={onCancel}
        >
          Volver sin cambiar
        </button>
      ) : null}
    </form>
  );
}

function Amounts({
  row,
  everyone,
  name,
  format,
  disabled,
  onDone,
  children,
}: {
  row: EditableRow;
  everyone: string[];
  name: (id: string) => string;
  format: (minor: bigint) => string;
  disabled: boolean;
  onDone: (amounts: Record<string, string>) => void;
  children: ReactNode;
}) {
  const [amounts, setAmounts] = useState<Record<string, string>>(() =>
    row.custom && !row.byItem ? row.customAmounts : {},
  );
  const written = everyone.filter((id) => (amounts[id] ?? "").trim());
  const total = signed(row.amountText) ?? 0n;
  const values = written.map((id) => signed(amounts[id]));
  const wrong = values.some((value) => value === null || value <= 0n);
  const left =
    total - values.reduce<bigint>((sum, value) => sum + (value ?? 0n), 0n);
  let ready = false;
  try {
    validateCustomSplit(
      total,
      written.map((participantId, index) => ({
        participantId,
        amountMinor: values[index] ?? 0n,
      })),
    );
    ready = !wrong;
  } catch {}
  return (
    <form
      className={styles.amounts}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready)
          onDone(
            Object.fromEntries(written.map((id) => [id, amounts[id].trim()])),
          );
      }}
    >
      <h3>¿Cuánto le toca a cada uno?</h3>
      <p>Deja vacío a quien no paga nada.</p>
      {everyone.map((id) => (
        <label key={id} className={styles.line}>
          <span>{name(id)}</span>
          <input
            aria-label={`Monto de ${name(id)}`}
            inputMode="decimal"
            maxLength={15}
            placeholder="0.00"
            disabled={disabled}
            value={amounts[id] ?? ""}
            onChange={(event) =>
              setAmounts((current) => ({
                ...current,
                [id]: event.target.value,
              }))
            }
          />
        </label>
      ))}
      <p role="status" className={ready ? styles.ok : styles.warn}>
        {wrong
          ? "Revisa los montos: deben ser positivos y con hasta dos decimales."
          : left > 0n
            ? `Falta repartir ${format(left)}${written.length ? "" : ` (${format(each(total, everyone.length))} cada uno si fuera igual)`}.`
            : left < 0n
              ? `Te pasaste por ${format(-left)}.`
              : `Reparto completo: ${format(total)}.`}
      </p>
      <button className={styles.primary} disabled={disabled || !ready}>
        Continuar
      </button>
      {children}
    </form>
  );
}
