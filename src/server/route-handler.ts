import "server-only";
import { createApi, type Action } from "./api";
import {
  accessRepository,
  expenseRepository,
  paymentRepository,
} from "./database";
import { requestSpace } from "./space-scope";
import { errorResponse } from "./http";
export async function route(request: Request, action: Action) {
  try {
    const space = [
      "context",
      "list",
      "mutate",
      "summary",
      "payments",
      "paymentMutate",
    ].includes(action)
      ? requestSpace(request)
      : undefined;
    const handle = createApi({
      access: accessRepository(space),
      expenses: expenseRepository(space),
      payments: paymentRepository(space),
      appUrl: process.env.APP_URL ?? "",
      rateSecret: process.env.RATE_LIMIT_SECRET ?? "",
      vercel: process.env.VERCEL === "1",
    });
    return await handle(request, action);
  } catch (e) {
    return errorResponse(e);
  }
}
