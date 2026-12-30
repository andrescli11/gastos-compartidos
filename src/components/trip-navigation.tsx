"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
} from "react";
type Navigation = {
  revision: number;
  register: (guard: () => boolean) => () => void;
  expire: () => void;
  /** Reads the page again, as when somebody enters the space. */
  refresh?: () => void;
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

/** For the page that provides the navigation: asks every open form before leaving. */
export function useNavigationGuards() {
  const guards = useRef(new Set<() => boolean>());
  const register = useCallback((guard: () => boolean) => {
    guards.current.add(guard);
    return () => {
      guards.current.delete(guard);
    };
  }, []);
  const canLeave = useCallback(
    () => [...guards.current].every((guard) => guard()),
    [],
  );
  return { register, canLeave };
}
