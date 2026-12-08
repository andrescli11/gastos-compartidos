// One-time production provisioning validation. Reads only ciphertext and verifier
// metadata from a sensitive env value; never prints codes, keys or ciphertext.
import { decryptPinCopy, validPinExportKey } from "../src/server/pin-vault.ts";
import { validPinVerifier, verifyPin } from "../src/server/pin-crypto.ts";

try {
  const records = JSON.parse(process.env.PIN_EXPORT_BOOTSTRAP ?? "null");
  const key = process.env.PIN_EXPORT_KEY ?? "";
  const secret = process.env.PIN_SECRET ?? "";
  if (
    !validPinExportKey(key) ||
    secret.length < 32 ||
    !Array.isArray(records) ||
    records.length !== 8
  )
    throw new Error();
  const ids = new Set();
  for (const value of records) {
    if (
      !value ||
      typeof value.id !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(value.id) ||
      ids.has(value.id.toLowerCase()) ||
      !validPinVerifier(value.verifier)
    )
      throw new Error();
    ids.add(value.id.toLowerCase());
    const pin = decryptPinCopy(
      value.encryptedPin,
      value.id,
      value.verifier,
      key,
    );
    if (!(await verifyPin(pin, value.id, secret, value.verifier)))
      throw new Error();
  }
  console.log(
    "PIN export provisioning: 8 encrypted copies verified against current PIN hashes.",
  );
} catch {
  console.error("PIN export provisioning failed. Credential data withheld.");
  process.exitCode = 1;
}
