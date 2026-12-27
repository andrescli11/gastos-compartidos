"use client";
import {
  equalSplit,
  formatMoney,
  parseMoney,
  validateCustomSplit,
  type Currency,
} from "@/domain/money";
import {
  readingShares,
  type ChatExpense,
  type ChatReading,
} from "@/domain/expense-chat";
import type { ImportRow } from "@/server/import-contract";
import { canActFor, today } from "./space-client";
import styles from "./expense-entry.module.css";

export type Session = {
  role: "participant" | "admin";
  participantId: string | null;
  participants: { id: string; displayName: string; managed?: boolean }[];
  csrfToken: string;
};
export type EditableRow = ImportRow & {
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
  /** How the assistant shared it; gone once the split is changed by hand. */
  reading?: ChatReading;
};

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
    );
    custom = equal.some(
      (s) =>
        row.splits.find((v) => v.participantId === s.participantId)
          ?.amountMinor !== s.amountMinor.toString(),
    );
  } catch {
    custom = row.splits.length > 0;
  }
  return {
    ...row,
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
export function payload(row: EditableRow): ImportRow {
  return {
    id: row.id,
    description: row.description,
    spentOn: row.spentOn,
    amountMinor: row.amountMinor,
    currency: row.currency,
    payerId: row.payerId,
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
  if (!row.description.trim() || row.description.length > 240)
    errors.push("Falta una descripción de hasta 240 caracteres.");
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
  OUTSIDE_TRIP_DATES: "La fecha está fuera de las fechas del viaje.",
  NON_EXPENSE_MOVEMENT:
    "El origen no identifica inequívocamente un gasto. Confirma su naturaleza.",
  INCONSISTENT_TOTALS: "El origen presenta totales inconsistentes.",
  REQUIRES_REVIEW: "Requiere revisión humana.",
  TRIP_DATES_NOT_CONFIGURED:
    "Las fechas del viaje no están configuradas: revisa la fecha manualmente.",
  TRIP_DATES_UNKNOWN:
    "Las fechas del viaje no están configuradas: revisa la fecha manualmente.",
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
      : equalParts(beneficiaries, amountText),
  };
}
/** The assistant's split applied to the people who take part now. */
export function readingSplit(
  amountText: string,
  reading: ChatReading,
  everyone: string[],
) {
  const shares = readingShares(amountText, reading, everyone);
  return splitFields(amountText, shares.beneficiaries, shares.customAmounts);
}
export function chatExpense(
  session: Session,
  item: ChatExpense,
  sourceRow: number,
): EditableRow {
  const row = manualExpense(session, sourceRow);
  let amountMinor = "";
  try {
    amountMinor = parseMoney(item.amount).toString();
  } catch {}
  return {
    ...row,
    description: item.description,
    spentOn: item.spentOn,
    amountText: item.amount,
    amountMinor,
    currency: item.currency,
    payerId: item.payerId,
    ...splitFields(item.amount, item.beneficiaries, item.customAmounts),
    evidence: chatEvidence,
    warnings: item.warnings,
    reading: item.reading,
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

/** Something the person wrote: the date alone comes filled in. */
export const started = (row: EditableRow) =>
  !!(row.description || row.amountText);
export function equalParts(ids: string[], amountText: string) {
  try {
    return equalSplit(parseMoney(amountText), ids).map((part) => ({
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
      : equalParts(ids, row.amountText);
    onChange({ beneficiaries: ids, splits, customAmounts });
  }
  const errors = started(row) ? rowErrors(row, session) : [];
  const repeated = row.warnings.includes("DUPLICATE_IN_BATCH");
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
        <label className={styles.wide}>
          Descripción
          <input
            id={`description-${row.id}`}
            aria-label={`Descripción ${label}`}
            maxLength={240}
            value={row.description}
            onChange={(e) => onChange({ description: e.target.value })}
          />
        </label>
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
                  : { splits: equalParts(row.beneficiaries, text) }),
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
        <label hidden={personal}>
          Pagado por
          <select
            aria-label={`Pagado por ${label}`}
            disabled={
              session.participants.filter((person) =>
                canActFor(session, person.id),
              ).length < 2 && !!row.payerId
            }
            value={row.payerId}
            onChange={(e) => onChange({ payerId: e.target.value })}
          >
            {!row.payerId ? <option value="">Seleccionar</option> : null}
            {session.participants.map((person) => (
              <option
                key={person.id}
                value={person.id}
                disabled={!canActFor(session, person.id)}
              >
                {person.displayName}
              </option>
            ))}
          </select>
        </label>
      </div>
      <details className={styles.split} hidden={personal}>
        <summary aria-label={`Cambiar reparto ${label}`}>
          <span>
            Reparto:{" "}
            {!row.beneficiaries.length
              ? "falta elegir"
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
                : equalParts(row.beneficiaries, row.amountText);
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
            Hay posibles duplicados por fecha, importe y moneda:{" "}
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
