import { useCallback, useSyncExternalStore } from "react";

/** Matches the phone-width breakpoint in studio.css, where the tools and tabs dock at the bottom. */
export const PHONE_WIDTH_QUERY = "(max-width: 640px)";

/** Too narrow for a row of brush styles between the tool rail and the action bar. */
export const NARROW_QUERY = "(max-width: 900px)";

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void): (() => void) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}
