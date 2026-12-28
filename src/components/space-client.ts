"use client";

import { useCallback } from "react";

export function useSpaceApi(spaceId?: string) {
  return useCallback(
    <T>(
      request: (url: string, init?: RequestInit) => Promise<T>,
      url: string,
      init?: RequestInit,
    ) => {
      if (!spaceId) return request(url, init);
      const headers = new Headers(init?.headers);
      headers.set("X-Space-Id", spaceId);
      return request(url, { ...init, headers });
    },
    [spaceId],
  );
}

type Actor = {
  role: "participant" | "admin";
  participantId: string | null;
  participants: { id: string; managed?: boolean }[];
};
/** Mirrors the server rule for usability only; PostgreSQL authorizes every write. */
export function canActFor(actor: Actor, participantId: string | null) {
  return (
    actor.role === "admin" ||
    (participantId !== null &&
      (actor.participantId === participantId ||
        actor.participants.some((p) => p.id === participantId && p.managed)))
  );
}

/** AAAA-MM-DD in the configured accounting timezone, independent of the device. */
export function today() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts();
  return ["year", "month", "day"]
    .map((type) => parts.find((part) => part.type === type)?.value)
    .join("-");
}
export function currentMonth() {
  return today().slice(0, 7);
}

export class SpaceError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

export async function spaceApi<T>(
  query = "",
  options?: RequestInit,
): Promise<T> {
  const response = await fetch("/api/spaces" + query, {
    cache: "no-store",
    ...options,
  });
  const data = await response.json();
  if (!response.ok)
    throw new SpaceError(
      data.error ?? "No se pudo completar la operación.",
      response.status,
      data.code,
    );
  return data;
}

export function spaceCommand<T>(
  csrfToken: string,
  key: string,
  command: object,
) {
  return spaceApi<T>("", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": csrfToken,
      "Idempotency-Key": key,
    },
    body: JSON.stringify(command),
  });
}
