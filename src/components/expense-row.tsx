"use client";
import {
  equalSplit,
  formatMoney,
  parseMoney,
  validateCustomSplit,
  type Currency,
} from "@/domain/money";
import {
  chatShares,
  type ChatExpense,
  type ChatPart,
} from "@/domain/expense-chat";
import {
  choose,
  draftItems,
  draftTotal,
  itemPeople,
  settledItems,
  signed,
  validItems,
  type DraftItem,
  type ExpenseItem,
} from "@/domain/expense-items";
import {
  boughtIn,
  cleanBank,
  conceptKey,
  guessPlace,
  type Hint,
} from "@/domain/expense-source";
import { mainPayer, payersProblem } from "@/domain/payers";
import type { ImportRow } from "@/server/import-contract";
import {
  BankData,
  DetailsFields,
  nameOf,
  type Details,
} from "./expense-details";
import PaidBy from "./paid-by";
import { canActFor, today } from "./space-client";
import styles from "./expense-entry.module.css";

export type Session = {
  role: "participant" | "admin";
  participantId: string | null;
  participants: { id: string; displayName: string; managed?: boolean }[];
  csrfToken: string;
  /** Earlier expenses of the account, to suggest name and place. */
  hints?: Hint[];
};
export type EditableRow = ImportRow &
  Pick<Details, "what" | "placeFound" | "noPlace"> & {
    amountText: string;
    beneficiaries: string[];
    custom: boolean;
    customAmounts: Record<string, string>;
    /** Read from a file: shown folded, with its origin. */
    imported: boolean;
    /** Needs attention, so it starts unfolded. */
    flagged: boolean;
    /** What could not be understood in the file. */
    notes: string[];
    /** What was bought; gone once the amount or the split is typed by hand. */
    draftItems: DraftItem[];
    /** Each item is paid by its own people. */
    byItem: boolean;
    /** How the assistant shared the amounts, to work them out again. */
    parts?: ChatPart[];
    /** What the person said, against what the assistant supposed. */
    told: { payer: boolean; split: boolean; people: boolean };
    /** Who takes part, when it is not everyone in the space. */
    among?: string[];
    /** Attached files it was read from, by their number in the conversation. */
    files?: number[];
    /** Look-alike expenses that the person said are other purchases. */
    apart?: string[];
  };
/** What the form cannot rebuild from the row that the server returns. */
export const kept = (row: EditableRow | undefined) =>
  row
    ? {
        what: row.what,
        placeFound: row.placeFound,
        noPlace: row.noPlace,
        draftItems: row.draftItems,
        byItem: row.byItem,
        parts: row.parts,
        told: row.told,
        among: row.among,
        files: row.files,
        apart: row.apart,
      }
    : {};
const nothingSaid = { payer: false, split: false, people: false };
export const equally: ChatPart[] = [
  { what: "", amount: null, who: "EVERYONE", people: [] },
];

const manualEvidence = "Entrada manual";
const chatEvidence = "Preparado en el chat";
export function decimal(minor: string) {
  if (!/^\d+$/.test(minor)) return "";
  const value = BigInt(minor);
  return `${value / 100n}.${(value % 100n).toString().padStart(2, "0")}`;
}
export function partMoney(
  minor: string | undefined,
  currency: ImportRow["currency"],
) {
  return currency && minor && /^[0-9]{1,20}$/.test(minor)
    ? formatMoney(BigInt(minor), currency)
    : "—";
}
export function editable(row: ImportRow): EditableRow {
  let custom = false;
  try {
    const equal = equalSplit(
      BigInt(row.amountMinor),
      row.splits.map((s) => s.participantId),
      mainPayer(row),
    );
    const each = BigInt(row.amountMinor) / BigInt(row.splits.length);
    // Before ADR045 the cents left over went to anyone.
    custom =
      equal.some(
        (s) =>
          row.splits.find((v) => v.participantId === s.participantId)
            ?.amountMinor !== s.amountMinor.toString(),
      ) &&
      row.splits.some((s) => {
        const more = BigInt(s.amountMinor) - each;
        return more !== 0n && more !== 1n;
      });
  } catch {
    custom = row.splits.length > 0;
  }
  const everyone = row.splits.map((s) => s.participantId);
  const items = row.items ? draftItems(row.items, everyone) : [];
  return {
    ...row,
    // Empty while the name is only suggested.
    description: row.nameAuto ? "" : row.description,
    what: row.nameAuto ? boughtIn(row.description, row, []) : "",
    draftItems: items,
    byItem:
      custom && !!row.items?.some((item) => item.participantIds.length > 0),
    told: nothingSaid,
    imported: row.evidence !== manualEvidence && row.evidence !== chatEvidence,
    flagged: needsAcknowledgement(row),
    notes: [],
    amountText: decimal(row.amountMinor),
    beneficiaries: row.splits.map((s) => s.participantId),
    custom,
    customAmounts: Object.fromEntries(
      row.splits.map((s) => [s.participantId, decimal(s.amountMinor)]),
    ),
  };
}
/** The items as they are saved, or nothing if they do not explain the expense. */
export function savedItems(
  row: Pick<
    EditableRow,
    | "draftItems"
    | "byItem"
    | "custom"
    | "beneficiaries"
    | "among"
    | "amountMinor"
    | "splits"
  >,
  everyone: string[],
): ExpenseItem[] | undefined {
  if (!row.draftItems.length) return undefined;
  const people = row.byItem ? (row.among ?? everyone) : row.beneficiaries;
  const items = settledItems(
    row.byItem
      ? row.draftItems
      : row.draftItems.map((item) => ({
          ...item,
          who: "EVERYONE",
          people: [],
        })),
    people,
  )?.map((item) =>
    // Amounts written by hand do not say who had what.
    row.custom && !row.byItem ? { ...item, participantIds: [] } : item,
  );
  return items && validItems(items, row.amountMinor, row.splits)
    ? items
    : undefined;
}
export function payload(row: EditableRow, session: Session): ImportRow {
  const items = savedItems(
    row,
    session.participants.map((person) => person.id),
  );
  const place = row.place?.trim();
  const bank = cleanBank(row.bank);
  return {
    ...(items ? { items } : {}),
    id: row.id,
    description: nameOf(row, session.hints),
    ...(row.description.trim() ? {} : { nameAuto: true }),
    ...(place ? { place } : {}),
    ...(bank ? { bank } : {}),
    spentOn: row.spentOn,
    amountMinor: row.amountMinor,
    currency: row.currency,
    payerId: row.payerId,
    ...(row.payers ? { payers: row.payers } : {}),
    splits: row.splits,
    selected: row.selected,
    reviewed: row.reviewed,
    keepBoth: row.keepBoth,
    evidence: row.evidence,
    sourceRow: row.sourceRow,
    ...(row.sourceSheet ? { sourceSheet: row.sourceSheet } : {}),
    warnings: row.warnings,
    duplicateExpenseIds: row.duplicateExpenseIds,
  };
}

export function rowErrors(row: EditableRow, session: Session): string[] {
  const errors: string[] = [];
  if (row.description.length > 240)
    errors.push("El nombre admite hasta 240 caracteres.");
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(row.spentOn) ||
    row.spentOn < "2000-01-01" ||
    row.spentOn > "2100-12-31" ||
    !Number.isFinite(Date.parse(row.spentOn + "T00:00:00Z")) ||
    new Date(row.spentOn + "T00:00:00Z").toISOString().slice(0, 10) !==
      row.spentOn
  )
    errors.push("Revisa la fecha real en formato AAAA-MM-DD.");
  if (!["PEN", "USD"].includes(row.currency))
    errors.push("Selecciona PEN o USD.");
  if (!session.participants.some((p) => p.id === row.payerId))
    errors.push("Selecciona el pagador.");
  const unpaid = payersProblem(
    row.payers,
    row.amountMinor,
    row.currency,
    (id) => canActFor(session, id),
  );
  if (unpaid) errors.push(unpaid);
  try {
    const amount = parseMoney(row.amountText);
    validateCustomSplit(
      amount,
      row.splits.map((s) => ({
        participantId: s.participantId,
        amountMinor: BigInt(s.amountMinor),
      })),
    );
    if (
      row.splits.length !== row.beneficiaries.length ||
      row.beneficiaries.some(
        (id) => !row.splits.some((part) => part.participantId === id),
      ) ||
      row.splits.some(
        (s) => !session.participants.some((p) => p.id === s.participantId),
      )
    )
      throw new Error();
  } catch {
    errors.push(
      "Revisa el importe y las partes: deben ser positivas y sumar el total al céntimo.",
    );
  }
  return errors;
}
const warningText: Record<string, string> = {
  FORMULA_LIKE_CONTENT:
    "Hay contenido parecido a una fórmula; no se ha ejecutado.",
  OUTSIDE_TRIP_DATES: "La fecha está fuera de las fechas del espacio.",
  NON_EXPENSE_MOVEMENT:
    "El origen no identifica inequívocamente un gasto. Confirma su naturaleza.",
  INCONSISTENT_TOTALS: "El origen presenta totales inconsistentes.",
  REQUIRES_REVIEW: "Requiere revisión humana.",
  TRIP_DATES_NOT_CONFIGURED:
    "Las fechas del espacio no están configuradas: revisa la fecha manualmente.",
  TRIP_DATES_UNKNOWN:
    "Las fechas del espacio no están configuradas: revisa la fecha manualmente.",
  DUPLICATE_IN_BATCH:
    "Otra fila seleccionada de este lote tiene la misma fecha, importe y moneda.",
};
export function manualExpense(session: Session, sourceRow = 1): EditableRow {
  const row = editable({
    id: crypto.randomUUID(),
    description: "",
    spentOn: today(),
    amountMinor: "",
    currency: "PEN",
    payerId: session.participantId ?? session.participants[0]?.id ?? "",
    splits: [],
    selected: true,
    reviewed: false,
    keepBoth: false,
    evidence: manualEvidence,
    sourceRow,
    warnings: [],
    duplicateExpenseIds: [],
  });
  row.beneficiaries = session.participants.map((p) => p.id);
  return row;
}
function splitFields(
  amountText: string,
  beneficiaries: string[],
  customAmounts: Record<string, string> | null,
  payerId: string,
) {
  return {
    beneficiaries,
    custom: customAmounts !== null,
    customAmounts: customAmounts ?? {},
    splits: customAmounts
      ? beneficiaries.map((participantId) => {
          let amountMinor = "";
          try {
            amountMinor = parseMoney(
              customAmounts[participantId] ?? "",
            ).toString();
          } catch {}
          return { participantId, amountMinor };
        })
      : equalParts(beneficiaries, amountText, payerId),
  };
}
export const amongIds = (row: EditableRow, session: Session) =>
  row.among ?? session.participants.map((person) => person.id);
/** Difference between the total and the items; null when one is not an amount. */
export function itemsGap(row: Pick<EditableRow, "draftItems" | "amountText">) {
  if (!row.draftItems.length) return 0n;
  const sum = draftTotal(row.draftItems);
  const total = signed(row.amountText);
  return sum === null || total === null ? null : total - sum;
}
/** The split worked out again for what the expense says now. */
export function recalculate(row: EditableRow, session: Session): EditableRow {
  const everyone = amongIds(row, session);
  let amountMinor = "";
  try {
    amountMinor = parseMoney(row.amountText).toString();
  } catch {}
  const shares =
    row.byItem || row.parts
      ? chatShares(
          {
            amount: row.amountText,
            items: row.draftItems,
            byItem: row.byItem,
            parts: row.parts ?? [],
            payerId: mainPayer(row),
          },
          everyone,
        )
      : {
          beneficiaries: row.beneficiaries.filter((id) =>
            everyone.includes(id),
          ),
          customAmounts: row.custom ? row.customAmounts : null,
        };
  return {
    ...row,
    amountMinor,
    ...splitFields(
      row.amountText,
      shares.beneficiaries,
      shares.customAmounts,
      mainPayer(row),
    ),
    // Correcting the items is what the warning asked for.
    warnings:
      row.draftItems.length && itemsGap(row) === 0n
        ? row.warnings.filter((code) => code !== "INCONSISTENT_TOTALS")
        : row.warnings,
    reviewed: false,
    keepBoth: false,
  };
}
export function chatExpense(
  session: Session,
  item: ChatExpense,
  sourceRow: number,
  loose: boolean,
  peopleTold: boolean,
): EditableRow {
  const bank = item.bank;
  const known = item.place ? null : guessPlace(bank, session.hints ?? []);
  // The text of the bank is not what was bought.
  const copied =
    !!conceptKey(bank?.concept) &&
    conceptKey(item.description) === conceptKey(bank?.concept);
  const row = recalculate(
    {
      ...manualExpense(session, sourceRow),
      description: item.named ? item.description : "",
      what: item.named || copied ? "" : item.description,
      place: item.place ?? (known?.sure ? known.place : undefined),
      placeFound: !item.place && !!known?.sure,
      bank,
      spentOn: item.spentOn,
      amountText: item.amount,
      currency: item.currency,
      payerId: item.payerId,
      payers: item.payers,
      draftItems: item.items,
      byItem: item.byItem,
      parts: item.byItem ? undefined : item.parts,
      evidence: chatEvidence,
      warnings: item.warnings,
      files: item.files,
      told: { ...item.told, people: loose ? peopleTold : item.told.split },
    },
    session,
  );
  // In a space, whoever pays nothing did not take part.
  return loose ||
    !row.beneficiaries.length ||
    row.beneficiaries.length === session.participants.length
    ? row
    : narrow(row, session, row.beneficiaries);
}
/** Limits an expense to some people, keeping who pays what among them. */
export function narrow(
  row: EditableRow,
  session: Session,
  ids: string[],
): EditableRow {
  const before = amongIds(row, session);
  const everyone = session.participants
    .map((person) => person.id)
    .filter((id) => ids.includes(id));
  const again = <T extends Pick<DraftItem, "who" | "people">>(part: T): T => ({
    ...part,
    ...(part.who === "EVERYONE"
      ? {}
      : choose(
          itemPeople(part, [...new Set([...before, ...everyone])]).filter(
            (id) => everyone.includes(id),
          ),
          everyone,
        )),
  });
  return recalculate(
    {
      ...row,
      among:
        everyone.length === session.participants.length ? undefined : everyone,
      draftItems: row.draftItems.map(again),
      parts: row.parts?.map(again),
    },
    session,
  );
}
/** An expense from the form or the template, ready for the guided steps. */
export function guided(
  row: EditableRow,
  session: Session,
  loose: boolean,
): EditableRow {
  if (row.byItem || row.parts || row.custom || row.among) return row;
  const all = session.participants.map((person) => person.id);
  const said = { payer: true, split: true, people: true };
  if (row.beneficiaries.length === all.length)
    return { ...row, parts: equally, told: said };
  if (!row.beneficiaries.length) return { ...row, told: said };
  return loose
    ? {
        ...row,
        parts: [
          { what: "todo", amount: null, ...choose(row.beneficiaries, all) },
        ],
        told: said,
      }
    : narrow(
        { ...row, parts: equally, told: said },
        session,
        row.beneficiaries,
      );
}
/** The draft for the assistant, which knows everyone in the space. */
export function chatDraft(row: EditableRow, session: Session): ChatExpense {
  const among = amongIds(row, session);
  const all = session.participants.map((person) => person.id);
  const wide = <T extends Pick<DraftItem, "who" | "people">>(part: T): T =>
    among.length === all.length
      ? part
      : { ...part, ...choose(itemPeople(part, among), all) };
  const place = row.place?.trim();
  const bank = cleanBank(row.bank);
  return {
    description: row.description.trim() || row.what,
    ...(row.description.trim() ? { named: true } : {}),
    ...(place ? { place } : {}),
    ...(bank ? { bank } : {}),
    spentOn: row.spentOn,
    amount: row.amountText.slice(0, 20),
    currency: row.currency,
    payerId: row.payerId,
    ...(row.payers ? { payers: row.payers } : {}),
    ...(row.files?.length ? { files: row.files } : {}),
    items: row.draftItems.map(wide),
    byItem: row.byItem,
    parts: row.byItem
      ? []
      : row.parts
        ? row.parts.map(wide)
        : row.custom
          ? row.beneficiaries.map((id) => ({
              what: "su parte",
              amount: (row.customAmounts[id] ?? "").slice(0, 20),
              who: "ONLY" as const,
              people: [id],
            }))
          : [
              {
                what: "todo",
                amount: null,
                ...choose(row.beneficiaries, all),
              },
            ],
    told: { payer: row.told.payer, split: row.told.split },
    warnings: row.warnings.filter(
      (code): code is ChatExpense["warnings"][number] =>
        code === "NON_EXPENSE_MOVEMENT" || code === "INCONSISTENT_TOTALS",
    ),
  };
}
/** Who shares the expense, in words, for the summaries. */
export function splitText(row: EditableRow, session: Session) {
  const name = (id: string) =>
    session.participants.find((person) => person.id === id)?.displayName ?? "";
  return row.custom
    ? row.splits
        .map(
          (part) =>
            `${name(part.participantId)} ${partMoney(part.amountMinor, row.currency)}`,
        )
        .join(", ")
    : row.beneficiaries.length === session.participants.length
      ? "Todos, en partes iguales"
      : `${row.beneficiaries.map(name).join(", ")}, en partes iguales`;
}
/** Warnings and possible duplicates need their own check before confirming. */
export function needsAcknowledgement(row: ImportRow) {
  return row.warnings.length > 0 || row.duplicateExpenseIds.length > 0;
}

/** Every other expense of the same day and amount was said to be another one. */
export function saidApart(row: EditableRow, rows: EditableRow[]) {
  const same = rows.filter(
    (other) =>
      other.id !== row.id &&
      other.selected &&
      other.spentOn === row.spentOn &&
      other.amountMinor === row.amountMinor &&
      other.currency === row.currency,
  );
  return (
    same.length > 0 && same.every((other) => row.apart?.includes(other.id))
  );
}
/** Something the person wrote: the date alone comes filled in. */
export const started = (row: EditableRow) =>
  !!(
    row.description ||
    row.amountText ||
    row.what ||
    row.place?.trim() ||
    row.bank
  );
export function equalParts(
  ids: string[],
  amountText: string,
  payerId?: string,
) {
  try {
    return equalSplit(parseMoney(amountText), ids, payerId).map((part) => ({
      participantId: part.participantId,
      amountMinor: part.amountMinor.toString(),
    }));
  } catch {
    return [];
  }
}
function splitStatus(row: EditableRow) {
  try {
    const total = parseMoney(row.amountText);
    const assigned = row.splits.reduce(
      (sum, part) =>
        sum +
        parseMoney(
          row.customAmounts[part.participantId] ?? decimal(part.amountMinor),
        ),
      0n,
    );
    const difference = total - assigned;
    if (!difference)
      return "Reparto completo: " + partMoney(total.toString(), row.currency);
    return (
      (difference > 0n
        ? "Falta repartir: "
        : "El reparto excede el gasto en: ") +
      partMoney(
        (difference < 0n ? -difference : difference).toString(),
        row.currency,
      )
    );
  } catch {
    return "Introduce importes válidos para repartir el total exacto.";
  }
}
/** Warnings and possible duplicates, with the checks they need. */
export function Acknowledgement({
  row,
  label,
  onChange,
}: {
  row: EditableRow;
  label: string;
  onChange: (values: Partial<EditableRow>, financial?: boolean) => void;
}) {
  const repeated = row.warnings.includes("DUPLICATE_IN_BATCH");
  return (
    <>
      {row.warnings.length ? (
        <ul>
          {row.warnings.map((code) => (
            <li key={code}>{warningText[code] ?? code}</li>
          ))}
        </ul>
      ) : null}
      {row.duplicateExpenseIds.length || repeated ? (
        <div className="notice">
          <p>
            Hay posibles duplicados por fecha, importe y moneda
            {row.bank?.operation ? ", o por número de operación" : ""}:{" "}
            {row.duplicateExpenseIds.length} gastos existentes
            {repeated ? " y otras filas de este lote" : ""}. Revisa las
            coincidencias antes de conservar ambos.
          </p>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={row.keepBoth}
              onChange={(e) =>
                onChange({ keepBoth: e.target.checked, reviewed: false }, false)
              }
            />
            Mantener ambos en {label}
          </label>
        </div>
      ) : null}
      {needsAcknowledgement(row) ? (
        <label className={styles.check}>
          <input
            type="checkbox"
            aria-label={`He revisado ${label}`}
            checked={row.reviewed}
            onChange={(e) => onChange({ reviewed: e.target.checked }, false)}
          />
          He revisado datos, reparto y advertencias del {label}; representa un
          gasto.
        </label>
      ) : null}
    </>
  );
}
export default function ExpenseRow({
  row,
  number,
  session,
  personal,
  onChange,
}: {
  row: EditableRow;
  number: number;
  session: Session;
  personal: boolean;
  /** Financial changes discard the previous review of this expense. */
  onChange: (values: Partial<EditableRow>, financial?: boolean) => void;
}) {
  const label = `gasto ${number}`;
  const everyone = session.participants.map((person) => person.id);
  function selectPeople(ids: string[]) {
    const customAmounts = { ...row.customAmounts };
    const splits = row.custom
      ? ids.map((participantId) => {
          const text = (customAmounts[participantId] ??= "");
          let amountMinor = "";
          try {
            amountMinor = parseMoney(text).toString();
          } catch {}
          return { participantId, amountMinor };
        })
      : equalParts(ids, row.amountText, mainPayer(row));
    onChange({ beneficiaries: ids, splits, customAmounts });
  }
  // What each one put is explained next to its amounts.
  const errors = started(row)
    ? rowErrors({ ...row, payers: undefined }, session)
    : [];
  return (
    <>
      {row.notes.length ? (
        <ul className={styles.missing}>
          {row.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
      <div className={styles.fields}>
        <DetailsFields
          details={row}
          hints={session.hints}
          label={label}
          nameId={`description-${row.id}`}
          onChange={onChange}
        />
        <label>
          Importe
          <input
            aria-label={`Importe ${label}`}
            inputMode="decimal"
            value={row.amountText}
            onChange={(e) => {
              const text = e.target.value;
              let amountMinor = "";
              try {
                amountMinor = parseMoney(text).toString();
              } catch {}
              onChange({
                amountText: text,
                amountMinor,
                ...(row.custom
                  ? {}
                  : {
                      splits: equalParts(
                        row.beneficiaries,
                        text,
                        mainPayer(row),
                      ),
                    }),
              });
            }}
          />
        </label>
        <label>
          Moneda
          <select
            aria-label={`Moneda ${label}`}
            value={row.currency}
            onChange={(e) => onChange({ currency: e.target.value as Currency })}
          >
            {!row.currency ? <option value="">Seleccionar</option> : null}
            <option>PEN</option>
            <option>USD</option>
          </select>
        </label>
        <label>
          Fecha
          <input
            aria-label={`Fecha ${label}`}
            type="date"
            min="2000-01-01"
            max="2100-12-31"
            value={row.spentOn}
            onChange={(e) => onChange({ spentOn: e.target.value })}
          />
        </label>
        {personal ? null : (
          <PaidBy
            people={session.participants}
            me={session.participantId}
            canAct={(id) => canActFor(session, id)}
            value={row}
            total={row.amountMinor}
            currency={row.currency}
            label={label}
            onChange={({ payerId, payers }) => onChange({ payerId, payers })}
          />
        )}
      </div>
      <BankData
        bank={row.bank}
        label={label}
        onChange={(bank) => onChange({ bank })}
      />
      <details className={styles.split} hidden={personal}>
        <summary aria-label={`Cambiar reparto ${label}`}>
          <span>
            Reparto:{" "}
            {!row.beneficiaries.length
              ? "falta elegir"
              : row.byItem
                ? "por ítem"
                : row.custom
                  ? "personalizado"
                  : row.beneficiaries.length === everyone.length
                    ? everyone.length === 1
                      ? "solo una persona"
                      : `entre los ${everyone.length}`
                    : splitText(row, session)}
          </span>
          <span className={styles.link}>Cambiar</span>
        </summary>
        <label>
          Tipo de reparto
          <select
            aria-label={`Tipo de reparto ${label}`}
            value={row.custom ? "custom" : "equal"}
            onChange={(e) => {
              const custom = e.target.value === "custom";
              const splits = custom
                ? row.splits
                : equalParts(row.beneficiaries, row.amountText, mainPayer(row));
              onChange({
                custom,
                splits,
                customAmounts: Object.fromEntries(
                  splits.map((part) => [
                    part.participantId,
                    decimal(part.amountMinor),
                  ]),
                ),
              });
            }}
          >
            <option value="equal">Partes iguales</option>
            <option value="custom">Personalizado</option>
          </select>
        </label>
        <fieldset>
          <legend>Repartir entre</legend>
          <label className={styles.person}>
            <input
              type="checkbox"
              aria-label={`Seleccionar todos ${label}`}
              checked={row.beneficiaries.length === everyone.length}
              onChange={(e) => selectPeople(e.target.checked ? everyone : [])}
            />
            Todos
          </label>
          {session.participants.map((person) => {
            const included = row.beneficiaries.includes(person.id);
            return (
              <div className={styles.person} key={person.id}>
                <label>
                  <input
                    type="checkbox"
                    aria-label={`${person.displayName} en ${label}`}
                    checked={included}
                    onChange={(e) =>
                      selectPeople(
                        e.target.checked
                          ? [...row.beneficiaries, person.id]
                          : row.beneficiaries.filter((id) => id !== person.id),
                      )
                    }
                  />
                  {person.displayName}
                </label>
                <input
                  aria-label={`Parte de ${person.displayName} ${label}`}
                  inputMode="decimal"
                  maxLength={15}
                  readOnly={!row.custom}
                  disabled={!included}
                  value={
                    !included
                      ? ""
                      : row.custom
                        ? (row.customAmounts[person.id] ?? "")
                        : decimal(
                            row.splits.find(
                              (part) => part.participantId === person.id,
                            )?.amountMinor ?? "",
                          )
                  }
                  onChange={(e) => {
                    let amountMinor = "";
                    try {
                      amountMinor = parseMoney(e.target.value).toString();
                    } catch {}
                    onChange({
                      customAmounts: {
                        ...row.customAmounts,
                        [person.id]: e.target.value,
                      },
                      splits: [
                        ...row.splits.filter(
                          (part) => part.participantId !== person.id,
                        ),
                        { participantId: person.id, amountMinor },
                      ],
                    });
                  }}
                />
              </div>
            );
          })}
        </fieldset>
        {row.custom ? (
          <p role="status">
            {splitStatus(row)}. El reparto debe sumar exactamente el importe del
            gasto.
          </p>
        ) : null}
      </details>
      {errors.length ? (
        <ul className={styles.missing}>
          {errors.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      ) : null}
      <Acknowledgement row={row} label={label} onChange={onChange} />
    </>
  );
}
