/** «Hugo Ríos» → «hugo_rios», the same proposal PostgreSQL makes. */
export function proposedUsername(name: string) {
  const words = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ");
  const last = words.length >= 4 ? words[2] : words[1];
  const value = [words[0], last].filter(Boolean).join("_").slice(0, 36);
  return validUsername(value) ? value : "";
}
export const validUsername = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z][a-z0-9_]{2,39}$/.test(value);

/** A Peruvian mobile by default; any other country is written with its «+». */
export function normalizePhone(value: string) {
  const text = value.replace(/[\s().-]/g, "");
  if (/^\+[1-9]\d{7,14}$/.test(text))
    return text.startsWith("+51") && !/^\+519\d{8}$/.test(text) ? null : text;
  if (/^(?:51)?9\d{8}$/.test(text)) return `+51${text.slice(-9)}`;
  return null;
}
export const showPhone = (phone: string) =>
  phone.replace(/^\+51(\d{3})(\d{3})(\d{3})$/, "+51 $1 $2 $3");

/** Usernames start with a letter, so both kinds never collide. */
export function loginName(value: string) {
  const text = value.trim();
  const phone = normalizePhone(text);
  if (phone) return { phone, username: null };
  const username = text.normalize("NFC").toLowerCase();
  return validUsername(username) ? { phone: null, username } : null;
}

export const validNewPin = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9]{6}$/.test(value);
/** Easy to guess: part of the phone, one digit repeated, or a run of digits. */
export function weakPin(pin: string, phone: string | null) {
  return (
    !!phone?.includes(pin) ||
    /^(\d)\1+$/.test(pin) ||
    "01234567890".includes(pin) ||
    "09876543210".includes(pin)
  );
}
export const weakPinMessage =
  "Elige otro PIN: no puede ser parte de tu celular ni una serie como 123456.";
export const initialPin = (phone: string) => phone.slice(-6);
