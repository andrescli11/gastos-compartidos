import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { PersistenceError } from "./expense-repository.ts";
import { validPin, validPinVerifier } from "./pin-crypto.ts";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const envelope =
  /^gcm1\$([A-Za-z0-9_-]{16})\$([A-Za-z0-9_-]{4})\$([A-Za-z0-9_-]{22})$/;
function canonical(value: string, size: number) {
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === size && bytes.toString("base64url") === value;
}
export function validPinExportKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(value) &&
    canonical(value, 32)
  );
}
export function validEncryptedPinCopy(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = envelope.exec(value);
  return (
    !!m && canonical(m[1], 12) && canonical(m[2], 3) && canonical(m[3], 16)
  );
}
function aad(id: string, verifier: string) {
  if (!uuid.test(id) || !validPinVerifier(verifier))
    throw new PersistenceError("UNAVAILABLE");
  return Buffer.from(
    `cusco-pin-export-v1\0${id.toLowerCase()}\0${createHash("sha256").update(verifier, "utf8").digest("hex")}`,
    "utf8",
  );
}
/** Authenticated copy bound to both account identity and the current salted verifier. */
export function encryptPinCopy(
  pin: string,
  id: string,
  verifier: string,
  key: string,
) {
  try {
    if (!validPin(pin) || !validPinExportKey(key)) throw new Error();
    const nonce = randomBytes(12);
    const cipher = createCipheriv(
      "aes-256-gcm",
      Buffer.from(key, "base64url"),
      nonce,
    );
    cipher.setAAD(aad(id, verifier));
    const encrypted = Buffer.concat([
      cipher.update(pin, "utf8"),
      cipher.final(),
    ]);
    return `gcm1$${nonce.toString("base64url")}$${encrypted.toString("base64url")}$${cipher.getAuthTag().toString("base64url")}`;
  } catch {
    throw new PersistenceError("UNAVAILABLE");
  }
}
export function decryptPinCopy(
  value: string,
  id: string,
  verifier: string,
  key: string,
) {
  try {
    if (!validEncryptedPinCopy(value) || !validPinExportKey(key))
      throw new Error();
    const [, nonce, encrypted, tag] = value.split("$");
    const cipher = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(key, "base64url"),
      Buffer.from(nonce, "base64url"),
    );
    cipher.setAAD(aad(id, verifier));
    cipher.setAuthTag(Buffer.from(tag, "base64url"));
    const pin = Buffer.concat([
      cipher.update(Buffer.from(encrypted, "base64url")),
      cipher.final(),
    ]).toString("utf8");
    if (!validPin(pin)) throw new Error();
    return pin;
  } catch {
    throw new PersistenceError("UNAVAILABLE");
  }
}
