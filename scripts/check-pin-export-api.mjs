import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { hashPin, verifyPin } from "../src/server/pin-crypto.ts";
import {
  encryptPinCopy,
  decryptPinCopy,
  validPinExportKey,
  validEncryptedPinCopy,
} from "../src/server/pin-vault.ts";
import { createPinApi } from "../src/server/pin-api.ts";
import { PinRepository } from "../src/server/pin-repository.ts";
import { csrfToken } from "../src/server/tokens.ts";
const id = "f4000000-0000-4000-8000-000000000001";
const other = "f4000000-0000-4000-8000-000000000002";
const pepper = "disposable-pin-export-contract-pepper-000000000";
const vaultKey = randomBytes(32).toString("base64url");
const session = "A".repeat(43);
const verifier = await hashPin("047", id, pepper);
const copy = encryptPinCopy("047", id, verifier, vaultKey);
assert(validPinExportKey(vaultKey));
assert(!validPinExportKey(vaultKey + "="));
assert(!validPinExportKey(" " + vaultKey));
assert(!validPinExportKey("!".repeat(43)));
assert(
  !validPinExportKey("A".repeat(42) + "B"),
  "noncanonical base64 key rejected",
);
assert(validEncryptedPinCopy(copy));
assert.equal(
  decryptPinCopy(copy, id, verifier, vaultKey),
  "047",
  "leading zero is preserved as text",
);
assert.equal(
  decryptPinCopy(copy, id.toUpperCase(), verifier, vaultKey),
  "047",
  "UUID identity is canonicalized",
);
assert.notEqual(
  encryptPinCopy("047", id, verifier, vaultKey),
  copy,
  "fresh nonce for every encrypted copy",
);
assert.throws(() => decryptPinCopy(copy, other, verifier, vaultKey));
assert.throws(() =>
  decryptPinCopy(copy, id, verifier, randomBytes(32).toString("base64url")),
);
assert.throws(() => encryptPinCopy("047", id, verifier, "bad-key"));
const refreshed = await hashPin("047", id, pepper);
assert.throws(
  () => decryptPinCopy(copy, id, refreshed, vaultKey),
  "copy cannot move to a new verifier",
);
const parts = copy.split("$");
parts[2] = (parts[2][0] === "A" ? "B" : "A") + parts[2].slice(1);
const corrupted = parts.join("$");
assert.throws(() => decryptPinCopy(corrupted, id, verifier, vaultKey));
assert.throws(() => decryptPinCopy(copy + "garbage", id, verifier, vaultKey));
let role = "admin",
  secretReads = 0,
  credentials = [
    {
      id,
      displayName: "Export fixture",
      role: "participant",
      version: 1,
      verifier,
      encryptedPin: copy,
    },
  ];
let capturedExchange;
let managed = [];
const dependencies = {
  appUrl: "https://app.example",
  secret: pepper,
  vaultKey,
  access: {
    context: async () => ({ role, participantId: null, participants: [] }),
  },
  pins: {
    users: async () => [],
    credential: async () => ({ verifier, version: 1, linkVersion: 1 }),
    exchange: async () => {
      throw Error("unexpected legacy exchange");
    },
    exchangeWithCopy: async (account, current, newSession, encrypted) => {
      capturedExchange = { account, current, newSession, encrypted };
      return { expiresAt: "2099-01-01T00:00:00Z" };
    },
    managedUsers: async () => [
      {
        id,
        displayName: "Export fixture",
        role: "participant",
        version: 1,
        pinEnabled: true,
        hasPin: true,
        own: false,
      },
    ],
    manage: async () => {
      throw Error("unexpected legacy manage");
    },
    manageWithCopy: async (_session, key, command, encrypted) => {
      managed.push({ key, command, encrypted });
      return { ok: true, ownSessionRevoked: false };
    },
    exportCredentials: async () => {
      secretReads++;
      return credentials;
    },
  },
};
const api = createPinApi(dependencies);
const request = (path = "/api/access/pin/export", body, headers = {}) =>
  new Request("https://app.example" + path, {
    method: "POST",
    headers: {
      Origin: "https://app.example",
      "Content-Type": "application/json",
      Cookie: `__Host-cusco_session=${session}`,
      "X-CSRF-Token": csrfToken(session),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const rejection = async (response, status) => {
  assert.equal(response.status, status);
  const error = await response.text();
  for (const sensitive of [
    "047",
    vaultKey,
    pepper,
    verifier,
    copy,
    "driver-private-detail",
  ])
    assert(!error.includes(sensitive), "private material absent from errors");
  assert.match(response.headers.get("cache-control"), /no-store/);
};
await rejection(
  await api(new Request("https://app.example/api/access/pin/export"), "export"),
  405,
);
await rejection(
  await api(
    request(undefined, undefined, { Origin: "https://evil.example" }),
    "export",
  ),
  403,
);
await rejection(
  await api(request(undefined, undefined, { Cookie: "" }), "export"),
  401,
);
await rejection(
  await api(request(undefined, undefined, { "X-CSRF-Token": "" }), "export"),
  403,
);
role = "participant";
await rejection(await api(request(), "export"), 403);
assert.equal(secretReads, 0, "authorization and CSRF precede credential reads");
role = "admin";
let response = await api(request(), "export");
assert.equal(response.status, 200);
assert.match(response.headers.get("content-type"), /spreadsheetml/);
assert.match(
  response.headers.get("content-disposition"),
  /pines-vigentes\.xlsx/,
);
for (const header of [
  "cache-control",
  "cdn-cache-control",
  "vercel-cdn-cache-control",
])
  assert.match(response.headers.get(header), /no-store/);
assert.equal(response.headers.get("x-content-type-options"), "nosniff");
const bytes = new Uint8Array(await response.arrayBuffer());
assert.deepEqual(
  [...bytes.slice(0, 2)],
  [80, 75],
  "export is an XLSX ZIP, never JSON plaintext",
);
credentials = [{ ...credentials[0], encryptedPin: null }];
await rejection(await api(request(), "export"), 409);
credentials = [{ ...credentials[0], encryptedPin: corrupted }];
await rejection(await api(request(), "export"), 409);
credentials = [{ ...credentials[0], encryptedPin: copy, verifier: refreshed }];
await rejection(await api(request(), "export"), 409);
credentials = [
  {
    ...credentials[0],
    verifier,
    encryptedPin: encryptPinCopy("048", id, verifier, vaultKey),
  },
];
await rejection(
  await api(request(), "export"),
  409,
  "decrypted PIN must also match current salted verifier",
);
credentials = [];
await rejection(await api(request(), "export"), 409);
const noKeyApi = createPinApi({ ...dependencies, vaultKey: "malformed" });
const reads = secretReads;
await rejection(await noKeyApi(request(), "export"), 409);
assert.equal(secretReads, reads, "invalid key fails before database secrets");
response = await api(request("/api/access/pin", { id, pin: "047" }), "login");
assert.equal(response.status, 200);
assert.equal(capturedExchange.account, id);
assert.equal(
  decryptPinCopy(capturedExchange.encrypted, id, verifier, vaultKey),
  "047",
);
assert(await verifyPin("047", id, pepper, capturedExchange.current.verifier));
const key = "f5000000-0000-4000-8000-000000000001";
for (let i = 0; i < 2; i++) {
  response = await api(
    request(
      "/api/access/pin/manage",
      { operation: "set", id, expectedVersion: 1, pin: "047" },
      { "Idempotency-Key": key },
    ),
    "manage",
  );
  assert.equal(response.status, 200);
}
assert.equal(
  managed[0].command.verifier,
  managed[1].command.verifier,
  "retry verifier remains deterministic for SQL idempotency",
);
assert.notEqual(
  managed[0].encrypted,
  managed[1].encrypted,
  "random ciphertext must be excluded from idempotency comparison",
);
for (const entry of managed)
  assert.equal(
    decryptPinCopy(entry.encrypted, id, entry.command.verifier, vaultKey),
    "047",
  );
response = await api(
  request(
    "/api/access/pin/manage",
    { operation: "disable", id, expectedVersion: 2 },
    { "Idempotency-Key": key },
  ),
  "manage",
);
assert.equal(response.status, 200);
assert.equal(managed.at(-1).encrypted, null);
const managedResponse = await api(
  new Request("https://app.example/api/access/pin/manage", {
    headers: { Cookie: `__Host-cusco_session=${session}` },
  }),
  "manage",
);
assert.equal(
  (await managedResponse.json()).users[0].hasExportCopy,
  false,
  "old mocks have explicit unavailable-copy state",
);
let query, parameters;
const repository = new PinRepository({
  query: async (q, p) => {
    query = q;
    parameters = p;
    return { rows: [{ result: { expiresAt: "2099-01-01T00:00:00Z" } }] };
  },
});
await repository.exchangeWithCopy(
  id,
  { verifier, version: 1, linkVersion: 1 },
  session,
  copy,
);
assert.match(query, /exchange_pin_with_copy\(/);
assert.equal(parameters[5], copy);
assert.notEqual(parameters[4], session);
const broken = createPinApi({
  ...dependencies,
  pins: {
    ...dependencies.pins,
    exportCredentials: async () => {
      throw Error("driver-private-detail");
    },
  },
});
await rejection(await broken(request(), "export"), 503);
console.log(
  "OK: authenticated PIN export copies, current-verifier coupling, admin/Origin/CSRF, no-store XLSX and leading-zero preservation.",
);
