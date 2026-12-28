// Login, invitations, contacts and users, with a scripted database.
import assert from "node:assert/strict";
import { hashPin, verifyPin } from "../src/server/pin-crypto.ts";
import { csrfToken, hashToken } from "../src/server/tokens.ts";
import { createUsersApi } from "../src/server/users-api.ts";

const id = "f2000000-0000-4000-8000-000000000001";
const secret = "disposable-pin-pepper-for-contract-tests-0000000";
const session = "A".repeat(43);
const token = "B".repeat(42) + "A";
const verifier = await hashPin("482913", id, secret);
assert(await verifyPin("482913", id, secret, verifier));
assert(!(await verifyPin("482914", id, secret, verifier)));
assert(!(await verifyPin("482913", id, secret + "changed", verifier)));
assert(await verifyPin("047", id, secret, await hashPin("047", id, secret)));
await assert.rejects(() => hashPin("0471", id, secret));

const calls = [];
let answers = {};
const api = createUsersApi({
  database: {
    query: async (text, values) => {
      const name = /app_api\.(\w+)/.exec(text)[1];
      if (name === "consume_quota") return { rows: [{ result: true }] };
      calls.push([name, values]);
      const answer = answers[name];
      if (answer instanceof Error) throw answer;
      return { rows: [{ result: answer ?? null }] };
    },
  },
  appUrl: "https://app.example",
  secret,
  quotaSecret: secret,
  vercel: false,
});
const post = (body, headers = {}) =>
  new Request("https://app.example/api", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://app.example",
      ...headers,
    },
    body: JSON.stringify(body),
  });
const inside = {
  Cookie: `__Host-cusco_session=${session}`,
  "X-CSRF-Token": csrfToken(session),
};
const last = () => calls.at(-1);

// Same answer whether the person exists, is disabled or the PIN is wrong.
const credential = { verifier, version: 1, linkVersion: 1 };
for (const [begin, pin] of [
  [{ id, credential, last: false }, "482914"],
  [{ id: null, credential: null, last: false }, "482913"],
  [{ id, credential: null, last: false }, "482913"],
]) {
  answers = { login_begin: begin };
  const response = await api(post({ login: "hugo_rios", pin }), "login");
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("set-cookie"), null);
  assert.deepEqual(await response.json(), {
    error: "Usuario o PIN incorrectos.",
  });
}
assert(!calls.some(([name]) => name === "login_finish"));
answers = { login_begin: { id, credential, last: true } };
let response = await api(post({ login: "hugo_rios", pin: "482914" }), "login");
assert.equal(response.status, 429);
assert.equal((await response.json()).lockedMinutes, 15);
// Locked: not even the right PIN is checked.
answers = { login_begin: { lockedSeconds: 61 } };
response = await api(post({ login: "900 000 101", pin: "482913" }), "login");
assert.equal(response.status, 429);
assert.equal(response.headers.get("retry-after"), "61");
assert.equal((await response.json()).lockedMinutes, 2);
assert.deepEqual(last()[1].slice(0, 2), [null, "+51900000101"]);
assert(!JSON.stringify(last()[1][2]).includes("900000101"));

answers = {
  login_begin: { id, credential, last: false },
  login_finish: { name: "Hugo", username: "hugo_rios" },
};
response = await api(post({ login: "Hugo_Rios", pin: "482913" }), "login");
assert.equal(response.status, 200);
assert.match(
  response.headers.get("set-cookie"),
  /HttpOnly; Secure; SameSite=Lax/,
);
assert.match(response.headers.get("cache-control"), /no-store/);
// The initial PIN gives a ticket to change it and no session.
answers.login_finish = { change: true };
response = await api(post({ login: "hugo_rios", pin: "482913" }), "login");
assert.equal(response.headers.get("set-cookie"), null);
const { change } = await response.json();
assert.equal(hashToken(change), last()[1][5]);
answers.login_finish = { expired: true };
response = await api(post({ login: "hugo_rios", pin: "482913" }), "login");
assert.equal(response.status, 403);
assert.equal(response.headers.get("set-cookie"), null);
assert.equal(
  (
    await api(
      post({ login: "x_y", pin: "482913" }, { Origin: "https://evil.example" }),
      "login",
    )
  ).status,
  403,
);
assert.equal(
  (await api(post({ login: "x_y", pin: "482913", admin: true }), "login"))
    .status,
  400,
);

// Invitations.
const seen = {
  kind: "contact",
  link: null,
  phone: "+51900000104",
  name: "Zoé",
};
answers = { invitation: { ...seen, link: id } };
response = await api(post({ operation: "view", token }), "invitation");
assert(!JSON.stringify(await response.json()).includes(id));
assert.equal(last()[1][0], hashToken(token));
const register = {
  operation: "register",
  token,
  name: "Zoé Luna",
  username: "zoe_luna",
  phone: "900000104",
  pin: "000104",
};
answers = {
  invitation: seen,
  invitation_register: { name: "Zoé Luna", username: "zoe_luna" },
};
assert.equal((await api(post(register), "invitation")).status, 400);
assert(!calls.some(([name]) => name === "invitation_register"));
response = await api(post({ ...register, pin: "482913" }), "invitation");
assert.equal(response.status, 200);
assert.match(response.headers.get("set-cookie"), /HttpOnly/);
assert.equal(last()[1][4], "+51900000104");
assert(await verifyPin("482913", last()[1][1], secret, last()[1][5]));
answers.invitation_register = { taken: "phone" };
response = await api(post({ ...register, pin: "482913" }), "invitation");
assert.equal(response.status, 409);
assert.equal(response.headers.get("set-cookie"), null);
assert(!/existe|registrad/.test((await response.json()).error));
answers.invitation = null;
assert.equal(
  (await api(post({ ...register, pin: "482913" }), "invitation")).status,
  410,
);
// A link for the PIN cannot create a user, nor the opposite.
answers.invitation = { ...seen, kind: "pin", link: id };
assert.equal(
  (await api(post({ ...register, pin: "482913" }), "invitation")).status,
  410,
);
assert.equal(
  (await api(post({ operation: "pin", token, pin: "900000" }), "invitation"))
    .status,
  400,
);
const accept = { operation: "link", token };
assert.equal((await api(post(accept), "invitation")).status, 401);
assert.equal(
  (await api(post(accept, { Cookie: inside.Cookie }), "invitation")).status,
  403,
);
answers = { invitation_link: { linked: true } };
assert.equal((await api(post(accept, inside), "invitation")).status, 200);

// Contacts and users need a session, the CSRF token and, for users, the role.
const save = { operation: "save", id, name: "Zoé", phone: null };
for (const action of ["contacts", "users"]) {
  assert.equal((await api(post(save), action)).status, 401);
  assert.equal(
    (await api(post(save, { Cookie: inside.Cookie }), action)).status,
    403,
  );
}
answers = { contact_invite: { expiresAt: "2099-01-01T00:00:00Z" } };
response = await api(post({ operation: "invite", id }, inside), "contacts");
assert.equal(hashToken((await response.json()).token), last()[1][2]);
response = await api(post({ ...save, phone: "123" }, inside), "contacts");
assert.equal(response.status, 400);
assert.match((await response.json()).error, /celular/);
const create = {
  operation: "create",
  id,
  name: "Hugo Ríos",
  username: "hugo_rios",
  phone: "+51 900 000 101",
};
answers = { user_list: Object.assign(new Error("private"), { code: "42501" }) };
response = await api(post(create, inside), "users");
assert.equal(response.status, 403);
assert(!JSON.stringify(await response.json()).includes("private"));
assert(!calls.some(([name]) => name === "user_create"));
answers = { user_list: [], user_create: { id } };
assert.equal((await api(post(create, inside), "users")).status, 200);
assert(await verifyPin("000101", id, secret, last()[1][5]));
answers.user_create = { taken: "username", suggestion: "hugo_rios2" };
response = await api(post(create, inside), "users");
assert.equal(response.status, 409);
assert.equal((await response.json()).suggestion, "hugo_rios2");
console.log(
  "OK: login by user or phone, lockout, first PIN without session, single-purpose links, CSRF and administrator-only users.",
);
