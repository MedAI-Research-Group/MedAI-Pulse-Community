import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type AnimationEvent,
} from "react";

/** Keep a conditionally rendered overlay mounted until its exit has finished. */
export function useOverlayClose(afterClose: () => void, duration = 300) {
  const [open, setOpen] = useState(true);
  const callback = useRef(afterClose);
  const pending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  callback.current = afterClose;
  const finish = useCallback(() => {
    if (!pending.current) return;
    pending.current = false;
    clearTimeout(timer.current);
    callback.current();
  }, []);
  const close = useCallback(() => {
    if (pending.current) return;
    pending.current = true;
    setOpen(false);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) finish();
    else timer.current = setTimeout(finish, duration + 50);
  }, [duration, finish]);
  useEffect(
    () => () => {
      pending.current = false;
      clearTimeout(timer.current);
    },
    [],
  );
  const onAnimationEnd = useCallback(
    (event: AnimationEvent<HTMLElement>) => {
      if (
        event.target === event.currentTarget &&
        event.currentTarget.dataset.state === "closed"
      )
        finish();
    },
    [finish],
  );
  return {
    open,
    close,
    onOpenChange: (value: boolean) => {
      if (!value) close();
    },
    onAnimationEnd,
  };
}
