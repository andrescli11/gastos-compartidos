import { createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import { PersistenceError, type SqlExecutor } from "./expense-repository.ts";
import {
  errorResponse,
  HttpError,
  jsonResponse,
  readJson,
  requireOrigin,
} from "./http.ts";
import {
  csrfToken,
  hashToken,
  ipQuotaHash,
  readSessionCookie,
  validToken,
  verifyCsrf,
} from "./tokens.ts";

type Dependencies = {
  database: SqlExecutor;
  appUrl: string;
  secret: string;
  vercel: boolean;
};
const id = z.uuid();
const token = z.string().refine(validToken);
const minor = z.string().regex(/^[1-9]\d{0,13}$/);
const count = z.number().int().min(2).max(50);
const guest = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("view"),
    token,
    key: token.optional(),
  }),
  z.strictObject({
    operation: z.literal("join"),
    token,
    key: token.optional(),
    /** Without it, whoever has the session open joins. */
    name: z.string().trim().min(1).max(60).optional(),
  }),
  z.strictObject({
    operation: z.literal("choose"),
    token,
    key: token.optional(),
    choice: z
      .union([
        z.strictObject({
          items: z.array(z.number().int().min(0).max(9999)).max(1000),
        }),
        z.strictObject({ amount: minor }),
      ])
      .nullable()
      .optional(),
    ready: z.boolean().optional(),
    putMinor: minor.nullable().optional(),
    leave: z.literal(true).optional(),
  }),
]);
const owner = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("open"),
    expense: id,
    mode: z.enum(["items", "amount", "equal"]),
    people: count.nullable(),
    payers: z
      .array(z.strictObject({ participantId: id, amountMinor: minor }))
      .max(49)
      .optional(),
  }),
  z.strictObject({
    operation: z.literal("people"),
    invite: id,
    people: count,
  }),
  z.strictObject({
    operation: z.enum(["confirmPut", "rejectPut"]),
    invite: id,
    person: id,
    putMinor: minor,
  }),
  z.strictObject({ operation: z.literal("remove"), invite: id, person: id }),
  z.strictObject({ operation: z.enum(["cancel", "renew"]), invite: id }),
  z.strictObject({
    operation: z.literal("finish"),
    invite: id,
    key: id,
    revision: z.number().int().min(1).max(2147483647),
    place: z.enum(["here", "add", "new", "personal"]),
    name: z.string().trim().min(1).max(80).optional(),
    parts: z
      .array(
        z.strictObject({
          person: id,
          shareMinor: minor.nullable(),
          as: id.optional(),
          name: z.string().trim().min(1).max(100).optional(),
        }),
      )
      .min(1)
      .max(50),
    items: z
      .array(
        z.strictObject({
          name: z.string().min(1).max(200),
          amountMinor: z.string().max(20),
          participantIds: z.array(id).max(50),
        }),
      )
      .max(1000)
      .optional(),
  }),
]);
const messages: Record<string, [number, string]> = {
  split_closed: [409, "Este reparto ya no acepta cambios."],
  split_full: [409, "Ya se unieron todas las personas."],
  split_name_taken: [
    409,
    "Ya se unió alguien con ese nombre. Agrega tu apellido o una inicial.",
  ],
  split_not_individual: [
    409,
    "Este gasto ya está repartido: corrígelo desde «Editar».",
  ],
  split_open: [409, "Este gasto tiene una invitación abierta."],
  too_many_splits: [
    409,
    "Tienes demasiadas invitaciones abiertas. Termina o cancela alguna.",
  ],
  invalid_choice: [
    409,
    "Lo que indicaste ya no entra en lo que falta repartir. Revísalo.",
  ],
  invalid_put: [
    400,
    "Lo que pusieron los demás debe ser menor que el total del gasto.",
  ],
  put_unconfirmed: [409, "Falta confirmar lo que puso alguien."],
  invalid_count: [
    409,
    "La cantidad no puede ser menor que las personas que ya se unieron.",
  ],
  split_same_person: [
    409,
    "Alguien aparece dos veces en el reparto. Quita a uno de los dos.",
  ],
  move_people_missing: [409, "Alguien del reparto no está en ese espacio."],
};

export function createInvitesApi(deps: Dependencies) {
  async function rpc(text: string, values: unknown[]) {
    try {
      return (await deps.database.query(`select ${text} as result`, values))
        .rows[0]?.result;
    } catch (error) {
      const { code, message = "" } = (error ?? {}) as {
        code?: string;
        message?: string;
      };
      if (messages[message]) throw new HttpError(...messages[message]);
      if (code === "28000") throw new PersistenceError("UNAUTHORIZED");
      if (code === "42501") throw new PersistenceError("FORBIDDEN");
      if (code === "40001") throw new PersistenceError("STALE_VERSION");
      if (code === "23505" || code === "40P01")
        throw new PersistenceError("CONFLICT");
      if (message === "daily_limit") throw new PersistenceError("DAILY_LIMIT");
      if (["22023", "22P02", "23514", "23503"].includes(code ?? ""))
        throw new PersistenceError("INVALID_INPUT");
      throw new PersistenceError("UNAVAILABLE");
    }
  }
  const quota = async (key: string, scope: "read" | "write") => {
    if (!(await rpc("app_api.consume_quota($1,$2)", [key, scope])))
      throw new HttpError(
        429,
        "Demasiadas solicitudes. Inténtalo en un minuto.",
      );
  };
  const address = (request: Request) =>
    ipQuotaHash(request, deps.secret, deps.vercel);
  /** It can be shown again without storing it; the database has its hash. */
  const linkToken = (invite: string) =>
    createHmac("sha256", deps.secret)
      .update("expense-invite-v1:" + invite.toLowerCase())
      .digest("base64url");
  const withLink = (state: unknown) => {
    const invite = state as { id: string; state: string } | null;
    return invite?.state === "open"
      ? {
          ...invite,
          token: linkToken(invite.id),
          url: new URL("/unirse#" + linkToken(invite.id), deps.appUrl).href,
        }
      : invite;
  };

  return {
    /** Whoever has the link, with or without a user. */
    async guest(request: Request): Promise<Response> {
      try {
        requireOrigin(request, deps.appUrl);
        const parsed = guest.safeParse(await readJson(request, 8192));
        if (!parsed.success) throw new PersistenceError("INVALID_INPUT");
        const body = parsed.data;
        const link = hashToken(body.token);
        const key = body.key ? hashToken(body.key) : null;
        let session: string | null = null;
        try {
          session = readSessionCookie(request);
        } catch {
          // Without a user the link is enough.
        }
        const view = async () => {
          const result = (await rpc("app_api.split_view($1,$2,$3)", [
            link,
            key,
            session && hashToken(session),
          ])) as { known?: boolean; session?: string | null } | null;
          return result;
        };
        const answer = (result: Awaited<ReturnType<typeof view>>) =>
          jsonResponse({
            invite: result,
            ...(result?.session && session
              ? { csrfToken: csrfToken(session) }
              : {}),
          });
        if (body.operation === "view") {
          const result = await view();
          // A whole table shares one address: whoever joined has their own.
          await quota(
            result?.known && (key || session)
              ? (key ?? hashToken(session!))
              : address(request),
            "read",
          );
          return answer(result);
        }
        await quota(address(request), "write");
        // The session only counts when the page itself asks for it.
        const csrf = request.headers.get("x-csrf-token");
        if (csrf && session) verifyCsrf(session, csrf);
        const account = csrf && session ? hashToken(session) : null;
        if (body.operation === "join")
          await rpc("app_api.split_join($1,$2,$3,$4)", [
            link,
            key,
            account,
            body.name ?? null,
          ]);
        else {
          const command = {
            choice: body.choice,
            ready: body.ready,
            putMinor: body.putMinor,
            leave: body.leave,
          };
          await rpc("app_api.split_choose($1,$2,$3,$4)", [
            link,
            key,
            account,
            JSON.stringify(command),
          ]);
        }
        return answer(await view());
      } catch (error) {
        return errorResponse(error);
      }
    },
    /** Whoever recorded the expense. */
    async owner(request: Request): Promise<Response> {
      try {
        const mutation = request.method === "POST";
        if (mutation) requireOrigin(request, deps.appUrl);
        else if (request.headers.get("sec-fetch-site") === "cross-site")
          throw new PersistenceError("FORBIDDEN");
        const session = readSessionCookie(request);
        const hash = hashToken(session);
        if (mutation) verifyCsrf(session, request.headers.get("x-csrf-token"));
        await quota(hash, mutation ? "write" : "read");
        if (!mutation) {
          const expense = new URL(request.url).searchParams.get("gasto");
          if (expense === null)
            return jsonResponse({
              open: await rpc("app_api.split_state($1,null)", [hash]),
            });
          if (!id.safeParse(expense).success)
            throw new PersistenceError("INVALID_INPUT");
          return jsonResponse({
            invite: withLink(
              await rpc("app_api.split_state($1,$2)", [hash, expense]),
            ),
            csrfToken: csrfToken(session),
          });
        }
        const parsed = owner.safeParse(await readJson(request, 262144));
        if (!parsed.success) throw new PersistenceError("INVALID_INPUT");
        const body = parsed.data;
        if (body.operation === "open") {
          const invite = randomUUID();
          return jsonResponse({
            invite: withLink(
              await rpc("app_api.split_open($1,$2,$3,$4,$5,$6,$7)", [
                hash,
                body.expense,
                invite,
                hashToken(linkToken(invite)),
                body.mode,
                body.people,
                body.payers?.length ? JSON.stringify(body.payers) : null,
              ]),
            ),
          });
        }
        if (body.operation === "finish") {
          const { key, invite, revision, place, name, parts, items } = body;
          const command = { place, name, parts, items };
          return jsonResponse(
            await rpc("app_api.split_finish($1,$2,$3,$4,$5)", [
              hash,
              key,
              invite,
              revision,
              JSON.stringify(command),
            ]),
          );
        }
        const { invite, ...command } = body;
        const changed = await rpc("app_api.split_change($1,$2,$3)", [
          hash,
          invite,
          JSON.stringify(command),
        ]);
        return jsonResponse(
          body.operation === "cancel"
            ? { ok: true }
            : { invite: withLink(changed) },
        );
      } catch (error) {
        return errorResponse(error);
      }
    },
  };
}
