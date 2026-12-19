import { useEffect, useRef } from "react";

export function useHotkeys(
  enabled: boolean,
  handlers: {
    onSearch?: () => void;
    onNext?: () => void;
    onPrev?: () => void;
    onEscape?: () => void;
  }
): void {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        ref.current.onSearch?.();
        return;
      }
      if (e.key === "Escape") {
        ref.current.onEscape?.();
        return;
      }
      if (typing) return;
      if (e.key === "/") {
        e.preventDefault();
        ref.current.onSearch?.();
        return;
      }
      if (e.key === "j") {
        e.preventDefault();
        ref.current.onNext?.();
      }
      if (e.key === "k") {
        e.preventDefault();
        ref.current.onPrev?.();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}
