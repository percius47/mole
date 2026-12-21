import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTriggerAlertsRuntime } from "../agent/triggers.js";
import { Watchdog } from "../agent/watchdog.js";
import {
  loadAlertsConfig,
  type AlertsConfig,
  type LoadAlertsConfigOptions,
} from "../shared/alerts-config.js";
import type { ServerConfig } from "../shared/types.js";
import { createApiRoutes, createIngestHandler } from "./api.js";
import { MoleDb } from "./db.js";
import { EventBus } from "./sse.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const MOLE_VERSION = "1.2.0";

export interface MoleServer {
  db: MoleDb;
  bus: EventBus;
  config: ServerConfig;
  alertsConfig: AlertsConfig | null;
  watchdog: Watchdog | null;
  close: () => Promise<void>;
  url: string;
}

export type StartMoleServerOptions = {
  alerts?: LoadAlertsConfigOptions;
  /** Force-start watchdog even with zero monitors (used by `mole watch`). */
  forceWatchdog?: boolean;
};

function extractApiKey(c: {
  req: { header: (n: string) => string | undefined };
}): string | null {
  const auth = c.req.header("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  const headerKey = c.req.header("x-mole-api-key");
  if (headerKey) return headerKey.trim();
  return null;
}

function resolveUiDir(config: ServerConfig): string | null {
  if (config.uiDir && fs.existsSync(config.uiDir)) return config.uiDir;
  const candidates = [
    path.resolve(__dirname, "../../apps/web/dist"),
    path.resolve(process.cwd(), "apps/web/dist"),
    path.resolve(__dirname, "../web"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "index.html"))) return c;
  }
  return null;
}

export async function startMoleServer(
  config: ServerConfig,
  options: StartMoleServerOptions = {}
): Promise<MoleServer> {
  const db = new MoleDb(config.dbPath);
  const bus = new EventBus();
  const alertsConfig = loadAlertsConfig(options.alerts ?? {});
  setTriggerAlertsRuntime(alertsConfig);
  const app = new Hono();

  if (config.corsOrigin) {
    app.use(
      "*",
      cors({
        origin: config.corsOrigin === "*" ? "*" : config.corsOrigin.split(",").map((s) => s.trim()),
        allowHeaders: ["Content-Type", "Authorization", "x-mole-api-key"],
        allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      })
    );
  } else {
    app.use(
      "*",
      cors({
        origin: (origin) => origin || "*",
        allowHeaders: ["Content-Type", "Authorization", "x-mole-api-key"],
        allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      })
    );
  }

  // Auth gate when MOLE_API_KEY is set
  app.use("*", async (c, next) => {
    if (!config.apiKey) return next();
    const p = c.req.path;
    if (p === "/health" || p === "/healthz" || p === "/readyz") return next();
    // Allow UI shell + assets without key (key gate is client-side for SPA),
    // but protect API + ingest.
    if (
      p === "/" ||
      p.startsWith("/assets/") ||
      p === "/index.html" ||
      p === "/favicon.svg" ||
      p.endsWith(".js") ||
      p.endsWith(".css") ||
      p.endsWith(".svg") ||
      p.endsWith(".png") ||
      p.endsWith(".ico")
    ) {
      return next();
    }
    if (p.startsWith("/api/") || p.startsWith("/v1/") || p === "/mcp" || p.startsWith("/mcp/")) {
      const key = extractApiKey(c);
      if (key !== config.apiKey) {
        return c.json({ error: "unauthorized" }, 401);
      }
    }
    return next();
  });

  app.get("/health", (c) => {
    const h = db.healthCheck();
    return c.json({
      ok: h.ok,
      service: "mole",
      version: MOLE_VERSION,
      dbPath: db.path,
      traces: h.traces,
      spans: h.spans,
      authRequired: Boolean(config.apiKey),
      retentionDays: config.retentionDays,
    });
  });

  app.get("/healthz", (c) => c.json({ ok: true }));
  app.get("/readyz", (c) => {
    try {
      const h = db.healthCheck();
      return c.json({ ok: h.ok, traces: h.traces, spans: h.spans });
    } catch (err) {
      return c.json({ ok: false, error: String(err) }, 503);
    }
  });

  app.post("/v1/traces", createIngestHandler(db, bus));

  // MCP JSON-RPC endpoint (Claude Code / Cursor / Codex compatible)
  app.post("/mcp", async (c) => {
    const { handleMcpBody } = await import("../mcp/protocol.js");
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
        400
      );
    }
    const result = await handleMcpBody(db, body);
    return c.json(result);
  });

  app.get("/mcp", (c) =>
    c.json({
      ok: true,
      protocol: "MCP JSON-RPC 2.0",
      versions: ["2024-11-05", "2025-03-26"],
      endpoint: "POST /mcp",
      stdio: "mole mcp",
      tools: [
        "list_traces",
        "get_trace",
        "get_errors",
        "get_trigger_alerts",
        "get_analytics",
        "setup_guide",
      ],
    })
  );

  app.get("/api/events", (c) => {
    if (config.apiKey) {
      const key = extractApiKey(c) ?? c.req.query("apiKey");
      if (key !== config.apiKey) return c.json({ error: "unauthorized" }, 401);
    }
    const clientId = `sse_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    return streamSSE(c, async (stream) => {
      const client = {
        id: clientId,
        send: (event: string, data: unknown) => {
          void stream.writeSSE({ event, data: JSON.stringify(data) });
        },
        close: () => {
          bus.remove(clientId);
        },
      };
      bus.add(client);
      void stream.writeSSE({
        event: "connected",
        data: JSON.stringify({ clientId, authRequired: Boolean(config.apiKey) }),
      });
      // Keepalive
      while (true) {
        await stream.sleep(15_000);
        try {
          await stream.writeSSE({ event: "ping", data: "{}" });
        } catch {
          break;
        }
      }
      bus.remove(clientId);
    });
  });

  // Auth probe for UI gate
  app.get("/api/auth/check", (c) => {
    if (!config.apiKey) return c.json({ required: false, ok: true });
    const key = extractApiKey(c);
    return c.json({ required: true, ok: key === config.apiKey });
  });

  let watchdog: Watchdog | null = null;
  const effectiveAlerts: AlertsConfig | null =
    alertsConfig ??
    (options.forceWatchdog
      ? {
          uiBaseUrl: `http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${config.port}`,
          channels: {},
          monitors: [],
        }
      : null);
  const shouldWatch =
    options.forceWatchdog ||
    Boolean(effectiveAlerts && effectiveAlerts.monitors.length > 0);
  if (shouldWatch && effectiveAlerts) {
    watchdog = new Watchdog({ db, bus, config: effectiveAlerts });
  }

  app.route(
    "/api",
    createApiRoutes(db, bus, { alertsConfig: effectiveAlerts, watchdog })
  );

  // Unmatched /api/* must return JSON 404 — never fall through to SPA index.html.
  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

  const uiDir = resolveUiDir(config);
  if (uiDir) {
    app.use("/*", serveStatic({ root: uiDir }));
    app.get("*", async (c) => {
      if (c.req.path.startsWith("/api/") || c.req.path === "/api") {
        return c.json({ error: "Not found" }, 404);
      }
      const index = path.join(uiDir, "index.html");
      if (fs.existsSync(index)) {
        return c.html(fs.readFileSync(index, "utf8"));
      }
      return c.text("Mole UI not built. Run npm run build:web", 404);
    });
  } else {
    app.get("/", (c) =>
      c.html(`<!doctype html><html><body style="font-family:system-ui;background:#1C1613;color:#F6EFE4;padding:2rem">
        <h1>Mole</h1>
        <p>API is up. Build the dashboard with <code>npm run build:web</code>.</p>
        <p><a href="/health" style="color:#E89B3C">/health</a></p>
      </body></html>`)
    );
  }

  let retentionTimer: NodeJS.Timeout | null = null;
  const maxDbMb = config.maxDbMb ?? 250;
  const prune = () => {
    try {
      if (config.retentionDays && config.retentionDays > 0) {
        const result = db.pruneOlderThan(config.retentionDays!);
        if (result.deletedTraces > 0) {
          bus.emit("traces.pruned", result);
        }
      }
      const sizeResult = db.pruneToMaxSizeMb(maxDbMb);
      if (sizeResult.deletedTraces > 0) {
        bus.emit("traces.pruned", sizeResult);
      }
    } catch {
      /* ignore */
    }
  };
  prune();
  retentionTimer = setInterval(prune, 60 * 60 * 1000);
  retentionTimer.unref?.();

  const server = serve({
    fetch: app.fetch,
    hostname: config.host,
    port: config.port,
  });

  await new Promise<void>((resolve) => {
    if (server.listening) resolve();
    else server.once("listening", () => resolve());
  });

  const address = server.address();
  const boundPort =
    typeof address === "object" && address ? address.port : config.port;
  const url = `http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${boundPort}`;

  if (watchdog) watchdog.start();

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    watchdog?.stop();
    setTriggerAlertsRuntime(null);
    if (retentionTimer) clearInterval(retentionTimer);
    if (onSignal) {
      process.removeListener("SIGTERM", onSignal);
      process.removeListener("SIGINT", onSignal);
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    db.close();
  };

  const onSignal =
    process.env.MOLE_NO_SIGNAL_HANDLERS === "1"
      ? null
      : () => {
          void close().finally(() => process.exit(0));
        };
  if (onSignal) {
    process.once("SIGTERM", onSignal);
    process.once("SIGINT", onSignal);
  }

  return {
    db,
    bus,
    config: { ...config, port: boundPort },
    alertsConfig,
    watchdog,
    close,
    url,
  };
}
