import "server-only";
import { sqlExecutor } from "./database";
import { errorResponse } from "./http";
import { createInvitesApi } from "./invites-api";

export async function invites(request: Request, side: "guest" | "owner") {
  try {
    return await createInvitesApi({
      database: sqlExecutor(),
      appUrl: process.env.APP_URL ?? "",
      secret: process.env.RATE_LIMIT_SECRET ?? "",
      vercel: process.env.VERCEL === "1",
    })[side](request);
  } catch (error) {
    return errorResponse(error);
  }
}
