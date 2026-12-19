import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startMoleServer, type MoleServer } from "../src/server/app.js";
import { emitTestTraces } from "../src/server/test-trace.js";

function tmpDb(): string {
  return path.join(os.tmpdir(), `mole-api-${Date.now()}-${Math.random()}.db`);
}

const servers: MoleServer[] = [];

async function boot(opts: { apiKey?: string | null; retentionDays?: number | null } = {}) {
  const server = await startMoleServer({
    host: "127.0.0.1",
    port: 0,
    dbPath: tmpDb(),
    retentionDays: opts.retentionDays ?? null,
    corsOrigin: null,
    apiKey: opts.apiKey ?? null,
    uiDir: null,
    openBrowser: false,
  });
  servers.push(server);
  return { server, port: server.config.port, base: server.url };
}

afterEach(async () => {
  while (servers.length) {
    const s = servers.pop()!;
    const p = s.db.path;
    await s.close();
    try {
      fs.unlinkSync(p);
    } catch {
      /* ignore */
    }
  }
});

describe("API features", () => {
  it("supports healthz/readyz, sessions, annotations, analytics, environments", async () => {
    const { server, base } = await boot();
    const hz = await fetch(`${base}/healthz`);
    expect(hz.status).toBe(200);
    const rz = await fetch(`${base}/readyz`);
    expect((await rz.json()).ok).toBe(true);

    await emitTestTraces({ db: server.db, bus: server.bus, multiEnv: true });

    const tracesAll = await fetch(`${base}/api/traces`).then((r) => r.json());
    expect(tracesAll.items.length).toBeGreaterThanOrEqual(2);

    const prod = await fetch(`${base}/api/traces?environment=prod`).then((r) => r.json());
    expect(prod.items.every((t: { environment: string }) => t.environment === "prod")).toBe(true);

    const sessions = await fetch(`${base}/api/sessions`).then((r) => r.json());
    expect(sessions.items.length).toBeGreaterThanOrEqual(1);

    const trace = await fetch(`${base}/api/traces/${prod.items[0].trace_id}`).then((r) => r.json());
    const spanId = trace.spans[0].span_id;
    const ann = await fetch(`${base}/api/spans/${spanId}/annotations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "good", score: 0.9, note: "ok" }),
    }).then((r) => r.json());
    expect(ann.label).toBe("good");

    const listed = await fetch(`${base}/api/spans/${spanId}/annotations`).then((r) => r.json());
    expect(listed.items.length).toBe(1);

    const analytics = await fetch(`${base}/api/analytics`).then((r) => r.json());
    expect(analytics.totalTraces).toBeGreaterThanOrEqual(2);
    expect(analytics.byEnvironment.length).toBeGreaterThanOrEqual(2);
    expect(analytics.p50LatencyMs).toBeGreaterThan(0);

    const diag = await fetch(`${base}/api/spans/${spanId}/diagnose`, {
      method: "POST",
    }).then((r) => r.json());
    expect(diag.mode).toBe("deterministic");
    expect(diag.summary).toBeTruthy();
  });

  it("enforces MOLE_API_KEY on ingest and API", async () => {
    const { base } = await boot({ apiKey: "secret-mole-key" });

    const denied = await fetch(`${base}/api/traces`);
    expect(denied.status).toBe(401);

    const ok = await fetch(`${base}/api/traces`, {
      headers: { authorization: "Bearer secret-mole-key" },
    });
    expect(ok.status).toBe(200);

    const ingestDenied = await fetch(`${base}/v1/traces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resourceSpans: [] }),
    });
    expect(ingestDenied.status).toBe(401);

    const ingestOk = await fetch(`${base}/v1/traces`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-mole-api-key": "secret-mole-key",
      },
      body: JSON.stringify({ resourceSpans: [] }),
    });
    expect(ingestOk.status).toBe(200);

    const health = await fetch(`${base}/healthz`);
    expect(health.status).toBe(200);
  });

  it("prunes old traces with retention", async () => {
    const { server } = await boot({ retentionDays: 1 });
    await emitTestTraces({ db: server.db, multiEnv: false, environment: "dev" });
    expect(server.db.listTraces({}).items.length).toBeGreaterThanOrEqual(1);

    // Manually backdate
    server.db.db
      .prepare("UPDATE traces SET end_time_ns = ?, start_time_ns = ?")
      .run((Date.now() - 10 * 86_400_000) * 1e6, (Date.now() - 10 * 86_400_000) * 1e6);
    const pruned = server.db.pruneOlderThan(1);
    expect(pruned.deletedTraces).toBeGreaterThanOrEqual(1);
    expect(server.db.listTraces({}).items.length).toBe(0);
  });
});
