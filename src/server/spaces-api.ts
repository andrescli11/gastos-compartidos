import "server-only";
import { z } from "zod";
import { accessRepository, paymentRepository, sqlExecutor } from "./database";
import { groupBalances } from "./group-balances";
import { personMovements, type SharedSpace } from "./person-movements";
import { movedBalances } from "./move-preview";
import { PersistenceError } from "./expense-repository";
import {
  errorResponse,
  HttpError,
  jsonResponse,
  privateHeaders,
  readJson,
  requireOrigin,
} from "./http";
import {
  csrfToken,
  hashToken,
  ipQuotaHash,
  readSessionCookie,
  verifyCsrf,
} from "./tokens";

const id = z.string().regex(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i);
const month = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/);
const currency = z.enum(["PEN", "USD"]);
const balanceType = z.enum(["pair", "group"]);
/** Parts of other people, as they were when they were reviewed. */
const coverage = {
  parts: z
    .array(
      z.strictObject({
        expense: id,
        person: id,
        version: z.number().int().min(1).max(2147483647),
      }),
    )
    .min(1)
    .max(30),
  /** Invited instead of lent; undoing needs no choice. */
  gift: z.boolean().optional(),
  undo: z.boolean(),
};
/** Expenses that change space, as they were when they were reviewed. */
const moving = {
  parts: z
    .array(
      z.strictObject({
        expense: id,
        version: z.number().int().min(1).max(2147483647),
      }),
    )
    .min(1)
    .max(50),
  target: id,
  /** Missing people who are added to that space first. */
  add: z.array(id).max(50),
};
const command = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("create"),
    name: z.string().trim().min(1).max(80),
    /** Contacts included from the start. */
    people: z.array(id).max(50).optional(),
    type: balanceType.optional(),
  }),
  z.strictObject({
    operation: z.literal("balanceType"),
    space: id,
    type: balanceType,
  }),
  z.strictObject({
    operation: z.literal("members"),
    space: id,
    people: z.array(id).min(1).max(50),
  }),
  z.strictObject({
    operation: z.literal("image"),
    space: id,
    /** Reduced JPEG, or null to remove it. PostgreSQL enforces the byte limit. */
    data: z.base64().max(87384).nullable(),
  }),
  z.strictObject({
    operation: z.literal("organizer"),
    space: id,
    person: id,
    organizer: z.boolean(),
  }),
  z.strictObject({
    operation: z.literal("pin"),
    space: id,
    pinned: z.boolean(),
  }),
  z.strictObject({
    operation: z.literal("people"),
    /** For an expense of Personal: contacts, or people who become one. */
    names: z.array(z.string().trim().min(1).max(100)).max(30),
    /** How many people without a name are needed. */
    unnamed: z.number().int().min(1).max(49).optional(),
  }),
  z.strictObject({ operation: z.literal("cover"), ...coverage }),
  z.strictObject({ operation: z.literal("move"), ...moving }),
  z.strictObject({
    operation: z.literal("settle"),
    person: id,
    currency,
    review: z.record(z.string(), z.unknown()),
    /** When the money was received; without it, today. */
    paidOn: z.iso.date().optional(),
  }),
]);

async function rpc(query: string, values: unknown[]) {
  try {
    const { rows } = await sqlExecutor().query(query, values);
    return rows[0]?.result;
  } catch (error) {
    if (error instanceof PersistenceError) throw error;
    const code = (error as { code?: string } | null)?.code;
    if (code === "28000") throw new PersistenceError("UNAUTHORIZED");
    if (code === "42501") throw new PersistenceError("FORBIDDEN");
    if (code === "40001") throw new PersistenceError("STALE_VERSION");
    if (code === "23505" || code === "40P01")
      throw new PersistenceError("CONFLICT");
    const reason = (error as { message?: string } | null)?.message;
    if (code === "55000")
      throw new HttpError(
        409,
        reason === "move_settled"
          ? "Ya se liquidó una parte: ese gasto no se puede mover."
          : reason === "split_open"
            ? "Ese gasto tiene una invitación abierta. Termina o cancela su reparto primero."
            : "Esa parte ya se liquidó: no se puede cambiar quién la paga.",
      );
    if (reason === "move_people_missing")
      throw new HttpError(
        409,
        "Alguien del reparto no participa en ese espacio.",
      );
    if (reason === "netting_needs_three")
      throw new HttpError(
        409,
        "Consolidado está disponible desde 3 participantes.",
      );
    if (code === "22023") throw new PersistenceError("INVALID_INPUT");
    throw new PersistenceError("UNAVAILABLE");
  }
}

function parsed(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new PersistenceError("INVALID_INPUT");
  }
}

export async function spacesApi(request: Request) {
  try {
    const mutation = request.method === "POST";
    if (mutation) requireOrigin(request, process.env.APP_URL ?? "");
    else if (request.headers.get("sec-fetch-site") === "cross-site")
      throw new PersistenceError("FORBIDDEN");
    const session = readSessionCookie(request);
    const hash = hashToken(session);
    if (mutation) verifyCsrf(session, request.headers.get("x-csrf-token"));
    const quota = mutation ? "write" : "read";
    const access = accessRepository();
    if (
      !(await access.quota(
        ipQuotaHash(
          request,
          process.env.RATE_LIMIT_SECRET ?? "",
          process.env.VERCEL === "1",
        ),
        quota,
      )) ||
      !(await access.quota(hash, quota))
    )
      throw new HttpError(
        429,
        "Demasiadas solicitudes. Inténtalo en un minuto.",
      );
    if (!mutation) {
      const query = new URL(request.url).searchParams;
      if (query.has("space"))
        return jsonResponse({
          people: await rpc("select app_api.space_people($1,$2) as result", [
            hash,
            id.parse(query.get("space")),
          ]),
        });
      if (query.has("image")) {
        const image = (await rpc(
          "select app_api.space_image($1,$2) as result",
          [hash, id.parse(query.get("image"))],
        )) as Buffer | null;
        if (!image) throw new HttpError(404, "Este espacio no tiene imagen.");
        // The address carries the version, so a new image is a new address.
        return new Response(new Uint8Array(image), {
          headers: {
            ...privateHeaders,
            "Content-Type": "image/jpeg",
            "Cache-Control": "private, max-age=604800, immutable",
          },
        });
      }
      // What this account knows of its own expenses, to recognize new ones.
      if (query.has("hints"))
        return jsonResponse({
          hints: await rpc("select app_api.expense_hints($1) as result", [
            hash,
          ]),
        });
      if (query.has("detail"))
        return jsonResponse({
          expenses: await rpc(
            "select app_api.month_expenses($1,$2) as result",
            [hash, month.parse(query.get("detail")) + "-01"],
          ),
          csrfToken: csrfToken(session),
        });
      // Whose parts can be paid to this person, and what would change.
      if (query.has("owed"))
        return jsonResponse({
          options: await rpc(
            "select app_api.cover_options($1,$2,$3) as result",
            [
              hash,
              id.parse(query.get("owed")),
              currency.parse(query.get("currency")),
            ],
          ),
        });
      if (query.has("cover")) {
        const input = z
          .strictObject(coverage)
          .parse(parsed(query.get("cover")!));
        return jsonResponse({
          preview: await rpc(
            "select app_api.cover_preview($1,$2,$3,$4) as result",
            [hash, JSON.stringify(input.parts), input.gift ?? null, input.undo],
          ),
        });
      }
      // Where these expenses can go, and what would change.
      if (query.has("movable"))
        return jsonResponse({
          options: await rpc("select app_api.move_options($1,$2) as result", [
            hash,
            z.array(id).min(1).max(50).parse(query.get("movable")!.split(",")),
          ]),
        });
      if (query.has("move")) {
        const input = z.strictObject(moving).parse(parsed(query.get("move")!));
        return jsonResponse({
          people: movedBalances(
            (await rpc("select app_api.move_preview($1,$2,$3,$4) as result", [
              hash,
              JSON.stringify(input.parts),
              input.target,
              input.add,
            ])) as Parameters<typeof movedBalances>[0],
          ),
        });
      }
      if (query.has("receipt"))
        return jsonResponse({
          receipt: await rpc(
            "select app_api.cross_space_receipt($1,$2) as result",
            [hash, id.parse(query.get("receipt"))],
          ),
        });
      // Everything two people spent and paid, space by space.
      if (query.has("movements")) {
        const shared = (await rpc(
          "select app_api.person_spaces($1,$2) as result",
          [hash, id.parse(query.get("movements"))],
        )) as SharedSpace[];
        return jsonResponse({
          movements: personMovements(
            await Promise.all(
              shared.map(async (space) => {
                const [context, { participants }] = await Promise.all([
                  paymentRepository(space.id).context(session),
                  accessRepository(space.id).context(session),
                ]);
                return { space, context, participants };
              }),
            ),
          ),
        });
      }
      if (query.has("person"))
        return jsonResponse({
          review: await rpc(
            "select app_api.cross_space_review($1,$2,$3) as result",
            [
              hash,
              id.parse(query.get("person")),
              currency.parse(query.get("currency")),
            ],
          ),
        });
      const value = month.parse(query.get("month"));
      const dashboard = (await rpc(
        "select app_api.space_dashboard($1,$2) as result",
        [hash, value + "-01"],
      )) as {
        spaces: { id: string; name: string; balanceType?: string }[];
        balances: unknown[];
      };
      const netted = await Promise.all(
        dashboard.spaces
          .filter((space) => space.balanceType === "group")
          .map(async (space) => {
            const [ledger, { participants }] = await Promise.all([
              paymentRepository(space.id).context(session),
              accessRepository(space.id).context(session),
            ]);
            return groupBalances(
              space,
              ledger,
              new Map(participants.map((one) => [one.id, one.displayName])),
            );
          }),
      );
      dashboard.balances.push(...netted.flat());
      return jsonResponse({ dashboard, csrfToken: csrfToken(session) });
    }
    const input = command.parse(await readJson(request, 1048576));
    const key = id.parse(request.headers.get("idempotency-key"));
    if (input.operation === "create")
      return jsonResponse(
        await rpc(
          "select app_api.space_create_with($1,$2,$3,$4,$5) as result",
          [hash, key, input.name, input.people ?? [], input.type ?? "pair"],
        ),
      );
    if (input.operation === "balanceType")
      return jsonResponse(
        await rpc("select app_api.space_balance_type($1,$2,$3) as result", [
          hash,
          input.space,
          input.type,
        ]),
      );
    if (input.operation === "members")
      return jsonResponse(
        await rpc("select app_api.space_members_add($1,$2,$3) as result", [
          hash,
          input.space,
          input.people,
        ]),
      );
    if (input.operation === "cover")
      return jsonResponse(
        await rpc("select app_api.cover_confirm($1,$2,$3,$4,$5) as result", [
          hash,
          key,
          JSON.stringify(input.parts),
          input.gift ?? null,
          input.undo,
        ]),
      );
    if (input.operation === "move")
      return jsonResponse(
        await rpc("select app_api.move_confirm($1,$2,$3,$4,$5) as result", [
          hash,
          key,
          JSON.stringify(input.parts),
          input.target,
          input.add,
        ]),
      );
    if (input.operation === "people") {
      const found = (await rpc(
        "select app_api.personal_people($1,$2,$3) as result",
        [hash, input.names, input.unnamed ?? 0],
      )) as { people: string[] } | { ambiguous: string };
      if ("ambiguous" in found)
        throw new HttpError(
          409,
          `Tienes más de un contacto llamado «${found.ambiguous}». Ponles nombres distintos en Contactos.`,
        );
      return jsonResponse(found);
    }
    if (input.operation === "organizer")
      return jsonResponse(
        await rpc("select app_api.space_organizer($1,$2,$3,$4) as result", [
          hash,
          input.space,
          input.person,
          input.organizer,
        ]),
      );
    if (input.operation === "pin")
      return jsonResponse(
        await rpc("select app_api.space_pin($1,$2,$3) as result", [
          hash,
          input.space,
          input.pinned,
        ]),
      );
    if (input.operation === "image")
      return jsonResponse(
        await rpc("select app_api.space_image_set($1,$2,$3) as result", [
          hash,
          input.space,
          input.data === null ? null : Buffer.from(input.data, "base64"),
        ]),
      );
    return jsonResponse(
      await rpc(
        "select app_api.cross_space_confirm($1,$2,$3,$4,$5,$6) as result",
        [
          hash,
          input.person,
          input.currency,
          key,
          JSON.stringify(input.review),
          input.paidOn ?? null,
        ],
      ),
    );
  } catch (error) {
    return errorResponse(
      error instanceof z.ZodError
        ? new PersistenceError("INVALID_INPUT")
        : error,
    );
  }
}
