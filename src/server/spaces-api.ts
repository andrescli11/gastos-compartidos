import "server-only";
import { z } from "zod";
import { accessRepository, sqlExecutor } from "./database";
import { PersistenceError } from "./expense-repository";
import {
  errorResponse,
  HttpError,
  jsonResponse,
  privateHeaders,
  readJson,
  requireOrigin,
} from "./http";
import { encryptPinCopy } from "./pin-vault";
import { hashPin, pinManagementSalt } from "./pin-crypto";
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
const command = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("create"),
    name: z.string().trim().min(1).max(80),
  }),
  z.strictObject({
    operation: z.literal("member"),
    space: id,
    person: id,
    guest: z.string().trim().min(1).max(100).optional(),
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
    operation: z.literal("loose"),
    /** Without access; PostgreSQL reuses the ones it already has. */
    names: z.array(z.string().trim().min(1).max(100)).max(30),
    /** Or how many people without a name are needed. */
    unnamed: z.number().int().min(1).max(49).optional(),
  }),
  z.strictObject({
    operation: z.literal("account"),
    name: z.string().trim().min(1).max(100),
    pin: z.string().regex(/^\d{3}$/),
  }),
  z.strictObject({
    operation: z.literal("settle"),
    person: id,
    currency,
    review: z.record(z.string(), z.unknown()),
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
    if (code === "22023") throw new PersistenceError("INVALID_INPUT");
    throw new PersistenceError("UNAVAILABLE");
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
      const dashboard = await rpc(
        "select app_api.space_dashboard($1,$2) as result",
        [hash, value + "-01"],
      );
      return jsonResponse({ dashboard, csrfToken: csrfToken(session) });
    }
    const input = command.parse(await readJson(request, 1048576));
    const key = id.parse(request.headers.get("idempotency-key"));
    if (input.operation === "create")
      return jsonResponse(
        await rpc("select app_api.space_create($1,$2,$3) as result", [
          hash,
          key,
          input.name,
        ]),
      );
    if (input.operation === "member")
      return jsonResponse(
        await rpc("select app_api.space_member_add($1,$2,$3,$4) as result", [
          hash,
          input.space,
          input.person,
          input.guest ?? null,
        ]),
      );
    if (input.operation === "loose")
      return jsonResponse(
        input.unnamed
          ? await rpc("select app_api.loose_unnamed($1,$2) as result", [
              hash,
              input.unnamed,
            ])
          : await rpc("select app_api.loose_people($1,$2) as result", [
              hash,
              input.names,
            ]),
      );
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
    if (input.operation === "account") {
      // Authorize before doing the PIN KDF. The SQL function rechecks access at write time.
      if ((await access.context(session)).role !== "admin")
        throw new PersistenceError("FORBIDDEN");
      const secret = process.env.PIN_SECRET ?? "";
      const verifier = await hashPin(
        input.pin,
        key,
        secret,
        pinManagementSalt(secret, hash, key, key),
      );
      return jsonResponse(
        await rpc("select app_api.account_create($1,$2,$3,$4,$5) as result", [
          hash,
          key,
          input.name,
          verifier,
          encryptPinCopy(
            input.pin,
            key,
            verifier,
            process.env.PIN_EXPORT_KEY ?? "",
          ),
        ]),
      );
    }
    return jsonResponse(
      await rpc(
        "select app_api.cross_space_confirm($1,$2,$3,$4,$5) as result",
        [hash, input.person, input.currency, key, JSON.stringify(input.review)],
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
