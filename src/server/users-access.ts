import "server-only";
import { sqlExecutor } from "./database";
import { errorResponse } from "./http";
import { createUsersApi } from "./users-api";

export async function usersAccess(
  request: Request,
  action: "login" | "invitation" | "contacts" | "users",
) {
  try {
    return await createUsersApi({
      database: sqlExecutor(),
      appUrl: process.env.APP_URL ?? "",
      secret: process.env.PIN_SECRET ?? "",
      quotaSecret: process.env.RATE_LIMIT_SECRET ?? "",
      vercel: process.env.VERCEL === "1",
    })(request, action);
  } catch (error) {
    return errorResponse(error);
  }
}
