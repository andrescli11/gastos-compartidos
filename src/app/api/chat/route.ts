import { createHash } from "node:crypto";
import { answerChat, parseChatRequest } from "@/server/expense-chat";
import { accessRepository } from "@/server/database";
import {
  errorResponse,
  HttpError,
  jsonResponse,
  readJson,
} from "@/server/http";
import { authorizeImport } from "@/server/import-auth";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
/** Only tells the page whether to offer the chat. */
export function GET() {
  return jsonResponse({ enabled: !!process.env.DEEPSEEK_API_KEY });
}
/** Proposes drafts. It has no way to save an expense. */
export async function POST(request: Request) {
  try {
    const { session, context } = await authorizeImport(request, true);
    const key = process.env.DEEPSEEK_API_KEY;
    if (!key) throw new HttpError(503, "El asistente no está configurado.");
    // Each turn costs money: 20 per minute and session, separate from logins.
    const quota = createHash("sha256").update(`chat:${session}`).digest("hex");
    if (!(await accessRepository().quota(quota, "exchange")))
      throw new HttpError(
        429,
        "Enviaste muchos mensajes. Inténtalo en un minuto.",
      );
    const input = parseChatRequest(await readJson(request, 4_400_000));
    return jsonResponse(
      await answerChat(input, context, {
        key,
        model: process.env.DEEPSEEK_MODEL,
      }),
    );
  } catch (error) {
    return errorResponse(error);
  }
}
