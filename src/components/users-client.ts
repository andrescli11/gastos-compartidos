import type { Result } from "./users-types";

export class UsersError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly data: Result = {},
  ) {
    super(message);
  }
}

/** Reads without a body; writes with one and, when there is a session, its token. */
export async function usersApi<T>(
  path: string,
  body?: object,
  csrf?: string,
): Promise<T> {
  let response: Response;
  let data: Result;
  try {
    response = await fetch(path, {
      cache: "no-store",
      credentials: "same-origin",
      ...(body
        ? {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(csrf ? { "X-CSRF-Token": csrf } : {}),
            },
            body: JSON.stringify(body),
          }
        : {}),
    });
    data = await response.json();
  } catch {
    throw new UsersError("No se pudo conectar. Inténtalo de nuevo.", 0);
  }
  if (!response.ok)
    throw new UsersError(
      typeof data.error === "string"
        ? data.error
        : "No se pudo completar la operación.",
      response.status,
      data,
    );
  return data as T;
}
export const message = (cause: unknown) =>
  cause instanceof UsersError
    ? cause.message
    : "No se pudo completar la operación.";

/** Who uses this device. The PIN is never stored. */
export type Remembered = { login: string; name: string };
const key = "gastos-compartidos:usuario";
export function remembered(): Remembered | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    return typeof value?.login === "string" && typeof value?.name === "string"
      ? { login: value.login, name: value.name }
      : null;
  } catch {
    return null;
  }
}
export function remember(who: Remembered | null) {
  try {
    if (who) localStorage.setItem(key, JSON.stringify(who));
    else localStorage.removeItem(key);
  } catch {
    // Without storage the next login simply asks for everything again.
  }
}
