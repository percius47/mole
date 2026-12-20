import { useCallback, useEffect, useState } from "react";
import type { ViewId } from "../types";

export interface RouteState {
  view: ViewId;
  traceId: string | null;
  spanId: string | null;
  sessionId: string | null;
}

function parseHash(): RouteState {
  const raw = window.location.hash.replace(/^#/, "") || "/traces";
  const [pathPart, queryPart] = raw.split("?");
  const parts = (pathPart ?? "").split("/").filter(Boolean);
  const view = (parts[0] as ViewId) || "traces";
  const allowed: ViewId[] = ["traces", "sessions", "analytics", "agent", "costs"];
  if (!allowed.includes(view)) {
    return { view: "traces", traceId: null, spanId: null, sessionId: null };
  }

  let spanId: string | null = null;
  if (queryPart) {
    const sp = new URLSearchParams(queryPart);
    spanId = sp.get("span") || sp.get("spanId");
  }

  if (view === "traces" && parts[1]) {
    // Support #/traces/:traceId/:spanId and #/traces/:traceId/spans/:spanId
    if (parts[2] === "spans" && parts[3]) spanId = parts[3]!;
    else if (parts[2] && parts[2] !== "spans") spanId = parts[2]!;
    return { view, traceId: parts[1], spanId, sessionId: null };
  }
  if (view === "sessions" && parts[1]) {
    return { view: "traces", traceId: null, spanId: null, sessionId: parts[1] };
  }
  return { view, traceId: null, spanId: null, sessionId: null };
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
