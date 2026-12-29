import { invites } from "@/server/invites";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const POST = (request: Request) => invites(request, "guest");
