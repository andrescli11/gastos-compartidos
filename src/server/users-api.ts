import { createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  initialPin,
  loginName,
  normalizePhone,
  validNewPin,
  validUsername,
  weakPin,
  weakPinMessage,
} from "../domain/users.ts";
import { PersistenceError, type SqlExecutor } from "./expense-repository.ts";
import {
  errorResponse,
  HttpError,
  jsonResponse,
  readJson,
  requireOrigin,
} from "./http.ts";
import {
  hashPin,
  validPin,
  validPinVerifier,
  verifyPin,
} from "./pin-crypto.ts";
import {
  csrfToken,
  hashToken,
  ipQuotaHash,
  newToken,
  readSessionCookie,
  sessionCookie,
  validToken,
  verifyCsrf,
} from "./tokens.ts";

type Dependencies = {
  database: SqlExecutor;
  appUrl: string;
  secret: string;
  quotaSecret: string;
  vercel: boolean;
};
type Action = "login" | "invitation" | "contacts" | "users";

const id = z.uuid();
const name = z.string().trim().min(1).max(100);
const phone = z
  .string()
  .max(30)
  .transform((value, context) => {
    const normalized = normalizePhone(value);
    if (normalized) return normalized;
    context.addIssue({ code: "custom", message: "phone" });
    return z.NEVER;
  });
const username = z.string().refine(validUsername);
const token = z.string().refine(validToken);
const newPin = z.string().refine(validNewPin);
const login = z.strictObject({
  login: z.string().max(60),
  pin: z.string().max(6),
});
const invitation = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("view"), token }),
  z.strictObject({
    operation: z.literal("register"),
    token,
    name,
    username,
    phone,
    pin: newPin,
  }),
  z.strictObject({ operation: z.literal("link"), token }),
  z.strictObject({
    operation: z.literal("pin"),
    token,
    phone: phone.optional(),
    pin: newPin,
  }),
]);
const contact = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("save"),
    id,
    name,
    phone: phone.nullable(),
  }),
  z.strictObject({ operation: z.literal("remove"), id }),
  z.strictObject({ operation: z.literal("invite"), id }),
]);
const user = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("create"), id, name, username, phone }),
  z.strictObject({
    operation: z.literal("edit"),
    id,
    username,
    phone: phone.nullable(),
  }),
  z.strictObject({ operation: z.literal("link"), id }),
  z.strictObject({ operation: z.literal("disable"), id }),
]);

const wrong = "Usuario o PIN incorrectos.";
const expiredLink =
  "Este enlace ya se usó o venció. Pide uno nuevo a quien te lo envió.";
type Result = Record<string, unknown>;

function locked(seconds: number) {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return jsonResponse(
    {
      error: `Demasiados intentos. Podrás volver a intentarlo en ${minutes === 1 ? "1 minuto" : `${minutes} minutos`}.`,
      lockedMinutes: minutes,
    },
    429,
    { "Retry-After": String(Math.max(1, seconds)) },
  );
}

/** Login, invitations, contacts and users. No public registration. */
export function createUsersApi(deps: Dependencies) {
  async function call(
    fn: string,
    values: unknown[],
  ): Promise<Result | Result[] | null> {
    try {
      const { rows } = await deps.database.query(
        `select app_api.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) as result`,
        values,
      );
      return (rows[0]?.result ?? null) as Result | Result[] | null;
    } catch (error) {
      if (error instanceof PersistenceError) throw error;
      const { code, message } = (error ?? {}) as {
        code?: string;
        message?: string;
      };
      if (message === "too_many_invitations")
        throw new HttpError(
          429,
          "Creaste muchas invitaciones hoy. Inténtalo mañana.",
        );
      if (code === "28000") throw new PersistenceError("UNAUTHORIZED");
      if (code === "42501") throw new PersistenceError("FORBIDDEN");
      if (["40001", "40P01", "23505"].includes(code ?? ""))
        throw new PersistenceError("CONFLICT");
      if (["22023", "22P02", "23514", "23503"].includes(code ?? ""))
        throw new PersistenceError("INVALID_INPUT");
      throw new PersistenceError("UNAVAILABLE");
    }
  }
  async function quota(key: string, scope: "exchange" | "read" | "write") {
    if (((await call("consume_quota", [key, scope])) as unknown) !== true)
      throw new HttpError(
        429,
        "Demasiadas solicitudes. Inténtalo en un minuto.",
      );
  }
  /** What another person already has, said without revealing whose it is. */
  function checked(result: Result | Result[] | null) {
    const value = (result ?? {}) as Result;
    if (value.invalid) throw new HttpError(410, expiredLink);
    if (value.taken === "username")
      return jsonResponse(
        {
          error: `Ese nombre de usuario ya existe. Puedes usar «${value.suggestion}».`,
          suggestion: value.suggestion,
        },
        409,
      );
    if (value.taken === "phone")
      return jsonResponse(
        { error: "No se puede usar ese celular. Revisa el número." },
        409,
      );
    return null;
  }

  async function enter(request: Request) {
    const input = login.parse(await readJson(request, 512));
    const who = loginName(input.login);
    if (!who || !validPin(input.pin))
      return jsonResponse({ error: wrong }, 401);
    // Unknown names lock and take as long as the ones that exist.
    const key = createHmac("sha256", deps.quotaSecret)
      .update(`login:${who.phone ?? who.username}`)
      .digest("hex");
    const attempt = (await call("login_begin", [
      who.username,
      who.phone,
      key,
    ])) as Result;
    if (typeof attempt.lockedSeconds === "number")
      return locked(attempt.lockedSeconds);
    const credential = attempt.credential as {
      verifier: string;
      version: number;
      linkVersion: number;
    } | null;
    const link =
      typeof attempt.id === "string"
        ? attempt.id
        : "00000000-0000-4000-8000-000000000000";
    const correct = await verifyPin(
      input.pin,
      link,
      deps.secret,
      credential?.verifier,
    );
    if (!correct || !credential)
      return attempt.last ? locked(900) : jsonResponse({ error: wrong }, 401);
    const session = newToken();
    const ticket = newToken();
    const result = (await call("login_finish", [
      link,
      credential.version,
      credential.linkVersion,
      credential.verifier,
      hashToken(session),
      hashToken(ticket),
    ])) as Result;
    if (result.expired)
      return jsonResponse(
        {
          error:
            "Tu PIN inicial venció. Pide al administrador un enlace para crear uno nuevo.",
        },
        403,
      );
    if (result.change) return jsonResponse({ change: ticket });
    return jsonResponse(result, 200, { "Set-Cookie": sessionCookie(session) });
  }

  async function invited(request: Request) {
    const input = invitation.parse(await readJson(request, 1024));
    const hash = hashToken(input.token);
    if (input.operation === "link") {
      const session = readSessionCookie(request);
      verifyCsrf(session, request.headers.get("x-csrf-token"));
      const result = (await call("invitation_link", [
        hashToken(session),
        hash,
      ])) as Result;
      if (result.own)
        throw new HttpError(
          409,
          "Esta invitación la creaste tú. Envíala a la otra persona.",
        );
      return checked(result) ?? jsonResponse({ ok: true });
    }
    const seen = (await call("invitation", [hash])) as Result | null;
    if (!seen) throw new HttpError(410, expiredLink);
    if (input.operation === "view") {
      const { link, ...shown } = seen;
      void link;
      return jsonResponse({ invitation: shown });
    }
    const registering = input.operation === "register";
    if (registering !== (seen.kind === "contact"))
      throw new HttpError(410, expiredLink);
    const number =
      input.phone ?? (typeof seen.phone === "string" ? seen.phone : null);
    if (weakPin(input.pin, number)) throw new HttpError(400, weakPinMessage);
    const link = registering ? randomUUID() : String(seen.link);
    const session = newToken();
    const verifier = await hashPin(input.pin, link, deps.secret);
    const result = (await call(
      registering ? "invitation_register" : "pin_choose",
      registering
        ? [
            hash,
            link,
            input.name,
            input.username,
            input.phone,
            verifier,
            hashToken(session),
          ]
        : [hash, link, input.phone ?? null, verifier, hashToken(session)],
    )) as Result;
    return (
      checked(result) ??
      jsonResponse(result, 200, { "Set-Cookie": sessionCookie(session) })
    );
  }

  async function contacts(request: Request, hash: string) {
    if (request.method === "GET")
      return { contacts: await call("contact_list", [hash]) };
    const input = contact.parse(await readJson(request, 1024));
    if (input.operation === "remove")
      return call("contact_remove", [hash, input.id]);
    if (input.operation === "invite") {
      const link = newToken();
      const result = (await call("contact_invite", [
        hash,
        input.id,
        hashToken(link),
      ])) as Result;
      return { ...result, token: link };
    }
    const result = (await call("contact_save", [
      hash,
      input.id,
      input.name,
      input.phone,
    ])) as Result;
    if (result.taken)
      throw new HttpError(409, "Ya tienes un contacto con ese celular.");
    return result;
  }

  async function users(request: Request, hash: string) {
    if (request.method === "GET")
      return { users: await call("user_list", [hash]) };
    const input = user.parse(await readJson(request, 1024));
    // Authorize before doing the PIN KDF. PostgreSQL checks again when writing.
    await call("user_list", [hash]);
    if (input.operation === "disable")
      return call("user_disable", [hash, input.id]);
    if (input.operation === "link") {
      const link = newToken();
      const result = (await call("user_pin_link", [
        hash,
        input.id,
        hashToken(link),
      ])) as Result;
      return { ...result, token: link };
    }
    if (input.operation === "edit")
      return call("user_edit", [hash, input.id, input.username, input.phone]);
    const verifier = await hashPin(
      initialPin(input.phone),
      input.id,
      deps.secret,
    );
    if (!validPinVerifier(verifier)) throw new PersistenceError("UNAVAILABLE");
    return call("user_create", [
      hash,
      input.id,
      input.name,
      input.username,
      input.phone,
      verifier,
    ]);
  }

  return async function handle(request: Request, action: Action) {
    try {
      const open = action === "login" || action === "invitation";
      const mutation = request.method === "POST";
      if (!mutation && (open || request.method !== "GET"))
        throw new HttpError(405, "Método no permitido.");
      if (mutation) requireOrigin(request, deps.appUrl);
      else if (request.headers.get("sec-fetch-site") === "cross-site")
        throw new PersistenceError("FORBIDDEN");
      await quota(
        ipQuotaHash(request, deps.quotaSecret, deps.vercel),
        open ? "exchange" : mutation ? "write" : "read",
      );
      if (action === "login") return await enter(request);
      if (action === "invitation") return await invited(request);
      const session = readSessionCookie(request);
      const hash = hashToken(session);
      if (mutation) verifyCsrf(session, request.headers.get("x-csrf-token"));
      await quota(hash, mutation ? "write" : "read");
      const result = await (action === "contacts"
        ? contacts(request, hash)
        : users(request, hash));
      return (
        checked(result) ??
        jsonResponse(
          mutation ? result : { ...result, csrfToken: csrfToken(session) },
        )
      );
    } catch (error) {
      if (error instanceof z.ZodError)
        return error.issues.some((issue) => issue.path[0] === "phone")
          ? jsonResponse(
              {
                error:
                  "Revisa el celular: 9 dígitos, o con + y el código de otro país.",
              },
              400,
            )
          : errorResponse(new PersistenceError("INVALID_INPUT"));
      return errorResponse(error);
    }
  };
}
