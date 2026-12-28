import { usersAccess } from "@/server/users-access";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function GET(request: Request) {
  return usersAccess(request, "users");
}
export function POST(request: Request) {
  return usersAccess(request, "users");
}
