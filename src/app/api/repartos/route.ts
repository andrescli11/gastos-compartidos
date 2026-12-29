import { invites } from "@/server/invites";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = (request: Request) => invites(request, "owner");
export const POST = (request: Request) => invites(request, "owner");
