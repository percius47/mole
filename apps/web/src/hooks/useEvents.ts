import { useEffect, useRef } from "react";
import { eventsUrl } from "../api";

export type MoleEventHandler = (event: string, data: unknown) => void;

export function useEvents(enabled: boolean, onEvent: MoleEventHandler): void {
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;

  useEffect(() => {
    if (!enabled) return;
    let es: EventSource | null = null;
    let closed = false;
    let retry: number | null = null;

    const connect = () => {
      if (closed) return;
      es = new EventSource(eventsUrl());
      const names = [
        "connected",
        "ping",
        "trace.ingested",
        "traces.cleared",
        "traces.pruned",
        "trigger.fired",
      ];
      for (const name of names) {
        es.addEventListener(name, (ev) => {
          const msg = ev as MessageEvent<string>;
          let data: unknown = msg.data;
          try {
            data = JSON.parse(msg.data);
          } catch {
            /* keep raw */
          }
          handlerRef.current(name, data);
        });
      }
      es.onerror = () => {
        es?.close();
        if (!closed) retry = window.setTimeout(connect, 2500);
      };
    };

    connect();
    return () => {
      closed = true;
      if (retry) window.clearTimeout(retry);
      es?.close();
    };
  }, [enabled]);
}
