import { PersistenceError } from "./expense-repository";

export const isSpaceId = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);

export function requestSpace(request: Request) {
  const value = request.headers.get("x-space-id");
  if (value === null) return undefined;
  if (!isSpaceId(value)) throw new PersistenceError("INVALID_INPUT");
  return value.toLowerCase();
}
