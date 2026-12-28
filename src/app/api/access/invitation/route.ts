import { usersAccess } from "@/server/users-access";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function POST(request: Request) {
  return usersAccess(request, "invitation");
}
