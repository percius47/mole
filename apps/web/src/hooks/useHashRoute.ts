import { useCallback, useEffect, useState } from "react";
import type { ViewId } from "../types";

export interface RouteState {
  view: ViewId;
  traceId: string | null;
  sessionId: string | null;
}

function parseHash(): RouteState {
  const raw = window.location.hash.replace(/^#/, "") || "/traces";
  const parts = raw.split("/").filter(Boolean);
  const view = (parts[0] as ViewId) || "traces";
  const allowed: ViewId[] = ["traces", "sessions", "analytics", "agent", "costs"];
  if (!allowed.includes(view)) return { view: "traces", traceId: null, sessionId: null };
  if (view === "traces" && parts[1]) {
    return { view, traceId: parts[1], sessionId: null };
  }
  if (view === "sessions" && parts[1]) {
    return { view: "traces", traceId: null, sessionId: parts[1] };
  }
  return { view, traceId: null, sessionId: null };
}

export function useHashRoute() {
  const [route, setRoute] = useState<RouteState>(() => parseHash());

  useEffect(() => {
    const onHash = () => setRoute(parseHash());
    window.addEventListener("hashchange", onHash);
    if (!window.location.hash) window.location.hash = "#/traces";
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const go = useCallback((next: string) => {
    window.location.hash = next.startsWith("#") ? next : `#${next}`;
  }, []);

  return { route, go };
}
