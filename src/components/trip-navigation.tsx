"use client";
import { createContext, useContext, useEffect, useRef } from "react";
type Navigation = {
  revision: number;
  register: (guard: () => boolean) => () => void;
  expire: () => void;
};
export const TripNavigation = createContext<Navigation | null>(null);

// Header actions must respect the active workspace's financial review/retry.
export function useTripNavigationGuard(guard: () => boolean) {
  const navigation = useContext(TripNavigation);
  const register = navigation?.register;
  const latest = useRef(guard);
  useEffect(() => {
    latest.current = guard;
  });
  useEffect(() => register?.(() => latest.current()), [register]);
}
export function useTripNavigation() {
  return useContext(TripNavigation);
}
