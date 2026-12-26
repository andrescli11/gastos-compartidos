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

/** Uses the configured accounting timezone, independent of the device's UTC offset. */
export function currentMonth() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
  }).formatToParts();
  return (
    parts.find((part) => part.type === "year")?.value +
    "-" +
    parts.find((part) => part.type === "month")?.value
  );
}
