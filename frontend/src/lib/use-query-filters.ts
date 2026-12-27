import { useCallback, useRef, useState } from "react";

export function useQueryFilters<T extends Record<string, string | boolean>>(
  initial: T,
  preset?: Partial<T>,
) {
  const initialFilters = useRef<{ draft: T; applied: T } | null>(null);
  if (initialFilters.current === null) {
    const defaults = { ...initial };
    initialFilters.current = { draft: defaults, applied: defaults };
  }
  const defaults = initialFilters.current;
  const [{ draft, applied }, setFilters] = useState(() => {
    if (!preset) return defaults;
    const filters = { ...defaults.draft, ...preset };
    return { draft: filters, applied: filters };
  });

  const setDraft = useCallback((updater: Partial<T> | ((prev: T) => T)) => {
    setFilters((previous) => ({
      ...previous,
      draft:
        typeof updater === "function"
          ? updater(previous.draft)
          : { ...previous.draft, ...updater },
    }));
  }, []);

  const submit = useCallback((override?: Partial<T>) => {
    setFilters(({ draft }) => {
      const next = { ...draft, ...override };
      return { draft: next, applied: next };
    });
  }, []);

  const reset = useCallback(() => setFilters(defaults), [defaults]);

  const applyNow = useCallback((patch: Partial<T>) => {
    setFilters(({ draft, applied }) => ({
      draft: { ...draft, ...patch },
      applied: { ...applied, ...patch },
    }));
  }, []);

  const keys = Object.keys(draft);
  const dirty =
    keys.length !== Object.keys(applied).length ||
    keys.some((key) => draft[key] !== applied[key]);

  return { draft, applied, dirty, setDraft, submit, reset, applyNow };
}
