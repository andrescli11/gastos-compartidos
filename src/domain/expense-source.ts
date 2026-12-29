/**
 * Where an expense comes from: what the bank wrote, the place, and the name.
 * Everything here runs in the app, without AI.
 */

/** As the bank wrote it. Only for whoever paid or recorded the expense. */
export type BankNote = {
  concept?: string;
  recipient?: string;
  /** The message sent with a transfer. */
  note?: string;
  /** HH:MM. */
  time?: string;
  method?: string;
  operation?: string;
};
export const BANK_LIMITS = {
  concept: 240,
  recipient: 160,
  note: 240,
  time: 5,
  method: 40,
  operation: 40,
} as const;
export const PLACE_LIMIT = 120;
export const BANK_FIELDS = Object.keys(BANK_LIMITS) as [
  keyof BankNote,
  ...(keyof BankNote)[],
];
/** An earlier expense of the same account, to recognize a new one. */
export type Hint = {
  place: string | null;
  concept: string | null;
  recipient: string | null;
  /** Only when the person wrote it. */
  name: string | null;
};

const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Long enough to be a card or an account. */
const account = /\d(?:[ -]?\d){11,}/g;
const spaced = (text: string) => text.replace(/\s+/g, " ").trim();
export const hideAccounts = (text: string) =>
  text.replace(account, (found) => `••••${found.slice(-4)}`);

export function validBank(value: unknown): value is BankNote {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length > 0 &&
    entries.every(
      ([key, text]) =>
        key in BANK_LIMITS &&
        typeof text === "string" &&
        !!text.trim() &&
        text.length <= BANK_LIMITS[key as keyof BankNote] &&
        (key !== "time" || clock.test(text)) &&
        (key === "operation" || hideAccounts(text) === text),
    )
  );
}
export const validPlace = (value: unknown): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= PLACE_LIMIT;
/** Keeps what can be saved. Undefined when there is nothing. */
export function cleanBank(
  value: { [K in keyof BankNote]?: string | null } | null | undefined,
): BankNote | undefined {
  const bank: BankNote = {};
  for (const key of BANK_FIELDS) {
    let text = spaced(value?.[key] ?? "");
    if (key === "time") {
      const [, hour, minutes] = /^(\d{1,2}):(\d{2})/.exec(text) ?? [];
      const half = /([ap])\.? ?m/i.exec(text)?.[1].toLowerCase();
      const at = half ? (Number(hour) % 12) + (half === "p" ? 12 : 0) : hour;
      text = hour ? `${String(at).padStart(2, "0")}:${minutes}` : "";
      if (!clock.test(text)) text = "";
    } else if (key !== "operation") text = hideAccounts(text);
    text = text.slice(0, BANK_LIMITS[key]).trim();
    if (text) bank[key] = text;
  }
  return Object.keys(bank).length ? bank : undefined;
}

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
/** Words of the payment company or of the company type, not of the place. */
const generic = new Set(
  "izi izipay niubiz vendemas culqi mercadopago mercado pago pagos pagoefectivo paypal pyu dlc yape plin pos visa mastercard amex compra compras consumo consumos cargo debito credito tarjeta transferencia transf operacion pe lima per peru sac sa eirl srl saa com www".split(
    " ",
  ),
);
const useful = (word: string) =>
  !generic.has(word) && !/^\d+$/.test(word) && !/\d{3}/.test(word);
/** What identifies the business in a bank concept. Empty: it says nothing. */
export function conceptKey(concept: string | null | undefined) {
  const key = plain(concept ?? "")
    .split(" ")
    .filter(useful)
    .join("");
  return key.length < 3 ? "" : key;
}
/** The concept as a readable name: «IZI*LA CALETA 0012» is «La Caleta». */
export function cleanConcept(concept: string | null | undefined) {
  const words = (concept ?? "")
    .split(/[^\p{L}\p{N}&'.]+/u)
    .map((word) => word.replace(/^\.+|\.+$/g, ""))
    .filter((word) => word && useful(plain(word).replace(/ /g, "")));
  return conceptKey(concept)
    ? words
        .map((word, at) => {
          const lower = word.toLocaleLowerCase("es");
          return at && /^(de|del|la|las|el|los|y|e|en|con)$/.test(lower)
            ? lower
            : lower.charAt(0).toLocaleUpperCase("es") + lower.slice(1);
        })
        .join(" ")
        .slice(0, PLACE_LIMIT)
    : "";
}

/** The different places of these expenses, the latest one first. */
function places(hints: Hint[]) {
  const found = new Map<string, string>();
  for (const { place } of hints)
    if (place && !found.has(plain(place))) found.set(plain(place), place);
  return [...found.values()];
}
export const knownPlaces = (hints: Hint[]) =>
  places(hints).sort((one, other) => one.localeCompare(other, "es"));
/**
 * Where it was, from earlier expenses with the same bank concept or recipient.
 * `sure` fills the field, still marked as a suggestion; otherwise it is asked.
 * Two places for the same concept say nothing.
 */
export function guessPlace(
  bank: BankNote | undefined,
  hints: Hint[],
): { place: string; sure: boolean } | null {
  const key = conceptKey(bank?.concept);
  if (key) {
    const keyed = hints.map((hint) => ({
      hint,
      key: conceptKey(hint.concept),
    }));
    const exact = places(
      keyed.filter((one) => one.key === key).map(({ hint }) => hint),
    );
    if (exact.length)
      return exact.length === 1 ? { place: exact[0], sure: true } : null;
    const near = places(
      keyed
        .filter(
          (one) =>
            Math.min(one.key.length, key.length) >= 5 &&
            (one.key.startsWith(key) || key.startsWith(one.key)),
        )
        .map(({ hint }) => hint),
    );
    if (near.length)
      return near.length === 1 ? { place: near[0], sure: false } : null;
    return { place: cleanConcept(bank!.concept), sure: false };
  }
  const recipient = plain(bank?.recipient ?? "");
  if (!recipient) return null;
  const found = places(
    hints.filter((hint) => plain(hint.recipient ?? "") === recipient),
  );
  return found.length === 1 ? { place: found[0], sure: true } : null;
}

type Named = {
  /** What was bought, without having been told a name: «Almuerzo». */
  what?: string;
  place?: string | null;
  bank?: BankNote;
  spentOn: string;
};
/** The name written at least twice for the same place, concept or person. */
function usualName({ place, bank }: Named, hints: Hint[]) {
  const key = conceptKey(bank?.concept);
  const recipient = plain(bank?.recipient ?? "");
  const same = place
    ? (hint: Hint) => plain(hint.place ?? "") === plain(place)
    : key
      ? (hint: Hint) => conceptKey(hint.concept) === key
      : recipient
        ? (hint: Hint) => plain(hint.recipient ?? "") === recipient
        : () => false;
  const count = new Map<string, { name: string; times: number }>();
  for (const hint of hints)
    if (hint.name && same(hint)) {
      const one = count.get(plain(hint.name)) ?? { name: hint.name, times: 0 };
      one.times++;
      count.set(plain(hint.name), one);
    }
  return (
    [...count.values()]
      .filter(({ times }) => times > 1)
      .sort((one, other) => other.times - one.times)[0]?.name ?? ""
  );
}
const months = "ene. feb. mar. abr. may. jun. jul. ago. set. oct. nov. dic.";
function describe({ what = "", place, bank, spentOn }: Named) {
  const bought = spaced(what);
  if (bought)
    return place && !plain(bought).includes(plain(place))
      ? `${bought} en ${place}`
      : bought;
  if (place) return place;
  if (bank?.recipient) return `${bank.method || "Pago"} a ${bank.recipient}`;
  const concept = cleanConcept(bank?.concept);
  if (concept) return concept;
  const [, month, day] = /^\d{4}-(\d{2})-(\d{2})$/.exec(spentOn) ?? [];
  const name = months.split(" ")[Number(month) - 1];
  return name ? `Gasto del ${Number(day)} ${name}` : "Gasto sin nombre";
}
/** The name of an expense that nobody named. It is never empty. */
export const suggestName = (expense: Named, hints: Hint[]) =>
  (usualName(expense, hints) || describe(expense)).slice(0, 240).trim();
/** What was bought, taken back from a suggested name to suggest another. */
export function boughtIn(name: string, expense: Named, hints: Hint[]) {
  if (
    name === suggestName({ ...expense, what: "" }, hints) ||
    name === describe({ ...expense, what: "" }) ||
    hints.some((hint) => hint.name && plain(hint.name) === plain(name))
  )
    return "";
  const end = ` en ${expense.place}`;
  return expense.place && name.endsWith(end)
    ? name.slice(0, -end.length)
    : name;
}
/** Whether saying the place adds something to the name. */
export const placeBeyond = (name: string, place: string | null | undefined) =>
  place && !plain(name).includes(plain(place)) ? place : "";
