import {
  csvCandidates,
  type CandidateWarning,
  type CsvCell,
  type CsvTable,
} from "./csv.ts";
import type { Currency } from "./money.ts";

/** The first four are required; files made with the previous template keep working. */
export const TEMPLATE_HEADERS = [
  "descripción",
  "fecha",
  "importe",
  "moneda",
  "pagado por",
  "repartir entre",
] as const;
const required = 4;

export type TemplateContext = {
  participants: { id: string; displayName: string }[];
  /** Used when the payer column is empty. */
  participantId: string | null;
  canPay: (id: string) => boolean;
};
export type TemplateRow = {
  sourceRow: number;
  description: string;
  spentOn: string;
  amountText: string;
  amountMinor: string;
  currency: Currency | "";
  /** Empty when the name is unknown or ambiguous: it is never guessed. */
  payerId: string;
  beneficiaries: string[];
  notes: string[];
  warnings: CandidateWarning[];
  evidence: string;
};

export function plain(text: string) {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}
function headerRow(table: CsvTable) {
  return table.rows.find((row) => row.cells.some((cell) => cell.text.trim()));
}
/** Column of every known header, or null when the table is not the template. */
function columns(table: CsvTable) {
  const header = headerRow(table);
  if (!header) return null;
  const found = TEMPLATE_HEADERS.map((name) =>
    header.cells.flatMap((cell, index) =>
      plain(cell.text) === plain(name) ? [index] : [],
    ),
  );
  if (
    found.some(
      (matches, index) =>
        matches.length > 1 || (index < required && !matches.length),
    )
  )
    return null;
  return {
    header,
    at: found.map((matches) => matches[0] as number | undefined),
  };
}
export function isTemplate(table: CsvTable) {
  return columns(table) !== null;
}

function date(value: string) {
  const local = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(value.trim());
  // Peruvian order, as the app shows dates: day, month and year.
  const iso = local
    ? `${local[3]}-${local[2].padStart(2, "0")}-${local[1].padStart(2, "0")}`
    : value.trim();
  const parsed = new Date(iso + "T00:00:00Z");
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) &&
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === iso
    ? iso
    : "";
}
function currency(value: string): Currency | "" {
  const text = plain(value);
  if (["pen", "s/", "s/.", "sol", "soles"].includes(text)) return "PEN";
  if (["usd", "us$", "dolar", "dolares"].includes(text)) return "USD";
  return "";
}
/** A full name, or the beginning of exactly one name. */
function person(text: string, context: TemplateContext) {
  const name = plain(text);
  const full = context.participants.filter(
    (item) => plain(item.displayName) === name,
  );
  const matches = full.length
    ? full
    : context.participants.filter((item) =>
        plain(item.displayName).startsWith(name + " "),
      );
  return { id: matches.length === 1 ? matches[0].id : null, many: matches };
}
function unknown(text: string, many: unknown[]) {
  return many.length
    ? `Hay más de una persona llamada «${text}» en este espacio.`
    : `No encontré a «${text}» en este espacio.`;
}

/** Reads the template exactly, without AI. Everything it returns is a draft. */
export function templateRows(
  table: CsvTable,
  context: TemplateContext,
): TemplateRow[] {
  const found = columns(table);
  if (!found) throw new Error("El archivo no usa la plantilla.");
  const { header, at } = found;
  const text = (index: number) => header.cells[at[index]!].text;
  const preview = csvCandidates(table, {
    description: text(0),
    date: text(1),
    amount: text(2),
    currency: text(3),
  });
  const cells = new Map(table.rows.map((row) => [row.row, row.cells]));
  return preview.candidates.map((candidate) => {
    const optional = (index: number): CsvCell | undefined =>
      at[index] === undefined
        ? undefined
        : cells.get(candidate.sourceRow)![at[index]];
    const notes: string[] = [];
    const payerText = optional(4)?.text.trim() ?? "";
    let payerId = context.participantId ?? "";
    if (payerText) {
      const match = person(payerText, context);
      payerId = match.id ?? "";
      if (!match.id)
        notes.push(
          `${unknown(payerText.slice(0, 80), match.many)} Elige quién pagó.`,
        );
      else if (!context.canPay(match.id)) {
        payerId = "";
        notes.push(
          `Solo ${match.many[0].displayName} puede registrar los gastos que pagó. Quita este gasto o elige otro pagador.`,
        );
      }
    }
    const splitText = optional(5)?.text.trim() ?? "";
    const everyone = context.participants.map((item) => item.id);
    let beneficiaries = everyone;
    if (splitText && !["todos", "todas"].includes(plain(splitText))) {
      const ids = new Set<string>();
      for (const part of splitText.split(/[,;\n]/).filter((v) => v.trim())) {
        const whole = person(part, context);
        const names = whole.many.length ? [part] : part.split(/\s+[ye]\s+/i);
        for (const name of names) {
          const match = person(name, context);
          if (match.id) ids.add(match.id);
          else
            notes.push(
              `${unknown(name.trim().slice(0, 80), match.many)} Revisa el reparto.`,
            );
        }
      }
      // An incomplete list would charge the wrong people: ask instead.
      beneficiaries = notes.some((note) => note.endsWith("Revisa el reparto."))
        ? []
        : everyone.filter((id) => ids.has(id));
    }
    const evidence = [
      ...Object.values(candidate.fields),
      ...[optional(4), optional(5)].filter((cell) => cell !== undefined),
    ]
      .map((cell, index) => `${TEMPLATE_HEADERS[index]}: ${cell.literal}`)
      .join("\n")
      .slice(0, 2000);
    return {
      sourceRow: candidate.sourceRow,
      description: (candidate.description ?? "").trim(),
      spentOn: date(candidate.fields.date.text),
      amountText: candidate.fields.amount.text.trim(),
      amountMinor: candidate.amountMinor ?? "",
      currency: currency(candidate.fields.currency.text),
      payerId,
      beneficiaries,
      notes,
      warnings: candidate.warnings.filter(
        (code) => code === "FORMULA_LIKE_CONTENT",
      ),
      evidence,
    };
  });
}
