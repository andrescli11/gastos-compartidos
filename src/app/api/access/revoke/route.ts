import { jsonResponse } from "@/server/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function POST() {
  return jsonResponse({ error: "El acceso se gestiona mediante PIN." }, 410);
}
