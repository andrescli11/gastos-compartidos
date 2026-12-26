import { jsonResponse } from "@/server/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function POST() {
  return jsonResponse({ error: "Elige tu usuario e ingresa con tu PIN." }, 410);
}
