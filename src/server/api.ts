import { Hono } from "hono";
import path from "node:path";
import { applyInstrumentation, previewInstrumentation, undoInstrumentation } from "../agent/patcher.js";
import { scanRepo } from "../agent/scanner.js";
import {
  diagnoseSpanDeterministic,
  diagnoseSpanOptionalLlm,
  evaluateTriggersForSpans,
} from "../agent/triggers.js";
import { buildTestAlertMessage, sendAlert } from "../agent/notifiers.js";
import { isRedactionEnabled, redactSpanForStorage } from "../agent/redact.js";
import type { Watchdog } from "../agent/watchdog.js";
import { listErrorItems } from "../mcp/tools.js";
import type { AlertsConfig } from "../shared/alerts-config.js";
import { newId } from "../shared/ids.js";
import type { MoleDb } from "./db.js";
import { normalizeOtlpExport, parseOtlpBody } from "./otlp.js";
import type { EventBus } from "./sse.js";
import { emitTestTraces } from "./test-trace.js";
import type { NormalizedSpan } from "../shared/types.js";

export type ApiRuntime = {
  alertsConfig?: AlertsConfig | null;
  watchdog?: Watchdog | null;
};

export type AppVars = {
  Variables: {
    db: MoleDb;
    bus: EventBus;
    apiKey: string | null;
  };
};

function spanRowToNormalized(row: ReturnType<MoleDb["getSpan"]>): NormalizedSpan | null {
  if (!row) return null;
  return {
    spanId: row.span_id,
    traceId: row.trace_id,
    parentSpanId: row.parent_span_id,
    name: row.name,
    spanKind: row.span_kind,
    serviceName: row.service_name,
    projectName: row.project_name,
    sessionId: row.session_id,
    environment: row.environment,
    startTimeNs: row.start_time_ns,
    endTimeNs: row.end_time_ns,
    durationMs: row.duration_ms,
    statusCode: row.status_code,
    statusMessage: row.status_message,
    model: row.model,
    provider: row.provider,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    totalTokens: row.total_tokens,
    estimatedCostUsd: row.estimated_cost_usd,
    inputPreview: row.input_preview,
    outputPreview: row.output_preview,
    attributes: JSON.parse(row.attributes_json),
    events: JSON.parse(row.events_json),
    resource: JSON.parse(row.resource_json),
  };
}

export function createApiRoutes(
  db: MoleDb,
  bus: EventBus,
  runtime: ApiRuntime = {}
): Hono {
  const api = new Hono();

  api.get("/traces", (c) => {
    const q = c.req.query();
    const result = db.listTraces({
      service: q.service,
      status: q.status,
      model: q.model,
      q: q.q,
      project: q.project,
      session: q.session,
      environment: q.environment,
      kind: q.kind,
      limit: q.limit ? Number(q.limit) : 50,
      cursor: q.cursor ? Number(q.cursor) : 0,
    });
    return c.json(result);
  });

  api.get("/traces/:traceId", (c) => {
    const data = db.getTrace(c.req.param("traceId"));
    if (!data) return c.json({ error: "not found" }, 404);
    return c.json(data);
  });

  api.delete("/traces", (c) => {
    db.clearTraces();
    bus.emit("traces.cleared", {});
    return c.json({ ok: true });
  });

  api.get("/sessions", (c) => {
    const q = c.req.query();
    return c.json({
      items: db.listSessions({
        environment: q.environment,
        project: q.project,
        limit: q.limit ? Number(q.limit) : 50,
      }),
    });
  });

  api.get("/analytics", (c) => {
    const environment = c.req.query("environment");
    return c.json(db.analytics({ environment }));
  });

  api.get("/spans/:spanId/annotations", (c) => {
    return c.json({ items: db.listAnnotations(c.req.param("spanId")) });
  });

  api.post("/spans/:spanId/annotations", async (c) => {
    const span = db.getSpan(c.req.param("spanId"));
    if (!span) return c.json({ error: "span not found" }, 404);
    const body = await c.req.json<{
      label?: string;
      score?: number;
      note?: string;
      annotatorKind?: string;
    }>();
    const row = db.addAnnotation({
      spanId: span.span_id,
      traceId: span.trace_id,
      label: body.label,
      score: body.score,
      note: body.note,
      annotatorKind: body.annotatorKind,
    });
    return c.json(row, 201);
  });

  api.post("/spans/:spanId/diagnose", async (c) => {
    const spanRow = db.getSpan(c.req.param("spanId"));
    if (!spanRow) return c.json({ error: "span not found" }, 404);
    const span = spanRowToNormalized(spanRow)!;
    const trace = db.getTrace(span.traceId);
    const ancestors =
      trace?.spans
        .filter((s) => s.span_id !== span.spanId)
        .map((s) => spanRowToNormalized(s)!)
        .filter(Boolean) ?? [];
    const useLlm = c.req.query("llm") === "1";
    const result = useLlm
      ? await diagnoseSpanOptionalLlm(span, ancestors)
      : diagnoseSpanDeterministic(span, ancestors);
    return c.json(result);
  });

  api.get("/cost-models", (c) => c.json({ items: db.getCostModels() }));

  api.put("/cost-models", async (c) => {
    const body = await c.req.json<{
      modelPattern: string;
      inputPer1m: number;
      outputPer1m: number;
    }>();
    const row = db.upsertCostModel(body.modelPattern, body.inputPer1m, body.outputPer1m);
    return c.json(row);
  });

  api.get("/triggers", (c) => c.json({ items: db.listTriggers() }));

  api.post("/triggers", async (c) => {
    const body = await c.req.json<{
      name: string;
      match: unknown;
      actionType: string;
      actionConfig?: unknown;
      cooldownSec?: number;
      enabled?: boolean;
    }>();
    const row = db.createTrigger(body);
    return c.json(row, 201);
  });

  api.patch("/triggers/:id", async (c) => {
    const body = await c.req.json();
    const row = db.updateTrigger(c.req.param("id"), body);
    if (!row) return c.json({ error: "not found" }, 404);
    return c.json(row);
  });

  api.delete("/triggers/:id", (c) => {
    const ok = db.deleteTrigger(c.req.param("id"));
    return ok ? c.json({ ok: true }) : c.json({ error: "not found" }, 404);
  });

  api.get("/trigger-runs", (c) => {
    const items = db.listTriggerRuns(100).map((r) => ({
      ...r,
      traceId: r.trace_id,
      spanId: r.span_id,
      createdAt: r.fired_at,
    }));
    return c.json({ items });
  });

  api.post("/triggers/:id/run", async (c) => {
    const trg = db.getTrigger(c.req.param("id"));
    if (!trg) return c.json({ error: "not found" }, 404);
    const body = (await c.req
      .json<{ traceId?: string; spanId?: string }>()
      .catch(() => ({}))) as { traceId?: string; spanId?: string };
    let span = body.spanId ? db.getSpan(body.spanId) : null;
    if (!span && body.traceId) {
      const t = db.getTrace(body.traceId);
      span = t?.spans.find((s) => s.status_code === "error") ?? t?.spans[0] ?? null;
    }
    if (!span) {
      const latest = db.listTraces({ limit: 1 }).items[0];
      if (latest) {
        const t = db.getTrace(latest.trace_id);
        span = t?.spans[0] ?? null;
      }
    }
    if (!span) return c.json({ error: "no span available to run against" }, 400);
    const normalized = spanRowToNormalized(span)!;
    await evaluateTriggersForSpans(db, [normalized], bus);
    // Force fire even if match fails? For manual run we fire notify path via re-eval;
    // also record an explicit run:
    const run = db.addTriggerRun({
      triggerId: trg.id,
      traceId: span.trace_id,
      spanId: span.span_id,
      status: "ok",
      output: { manual: true, span: span.name },
    });
    bus.emit("trigger.fired", {
      triggerId: trg.id,
      triggerName: trg.name,
      traceId: span.trace_id,
      spanId: span.span_id,
      output: { manual: true },
    });
    return c.json({ run, trigger: trg });
  });

  api.get("/insights", (c) => c.json({ items: db.listInsights(100) }));

  api.get("/errors", (c) => {
    const q = c.req.query();
    return c.json(
      listErrorItems(db, {
        env: q.env ?? q.environment ?? "all",
        sinceMinutes: q.sinceMinutes ? Number(q.sinceMinutes) : 60,
        limit: q.limit ? Number(q.limit) : 20,
      })
    );
  });

  api.post("/agent/scan", async (c) => {
    const body = await c.req.json<{ repoPath: string }>();
    const profile = scanRepo(body.repoPath);
    db.saveRepoScan({ repoPath: profile.repoPath, detected: profile, status: "scanned" });
    return c.json(profile);
  });

  api.post("/agent/propose", async (c) => {
    const body = await c.req.json<{ repoPath: string; mode?: "auto" | "selective" }>();
    const mode = body.mode === "selective" ? "selective" : "auto";
    const preview = previewInstrumentation(body.repoPath, { mode });
    db.saveRepoScan({
      repoPath: preview.profile.repoPath,
      detected: preview.profile,
      status: "proposed",
      patch: {
        unifiedDiff: preview.unifiedDiff,
        patch: preview.patch,
        dirtyFiles: preview.dirtyFiles,
        mode: preview.mode,
      },
    });
    return c.json(preview);
  });

  api.post("/agent/apply", async (c) => {
    const body = await c.req.json<{
      repoPath: string;
      force?: boolean;
      mode?: "auto" | "selective";
    }>();
    try {
      const applied = applyInstrumentation(body.repoPath, {
        force: body.force,
        mode: body.mode === "selective" ? "selective" : "auto",
      });
      db.saveRepoScan({
        repoPath: applied.repoPath,
        detected: applied.profile,
        status: "applied",
        patch: applied,
      });
      return c.json(applied);
    } catch (err) {
      return c.json({ error: String(err) }, 409);
    }
  });

  api.post("/agent/undo", async (c) => {
    const body = await c.req.json<{ repoPath: string }>();
    const abs = path.resolve(body.repoPath);
    const scan = db.getLatestRepoScan(abs);
    if (!scan?.patch_json) return c.json({ error: "no applied patch found" }, 404);
    const patch = JSON.parse(scan.patch_json) as {
      files: Array<{ path: string; previous: string | null; next: string }>;
    };
    undoInstrumentation(abs, patch);
    db.saveRepoScan({
      repoPath: abs,
      detected: JSON.parse(scan.detected_json),
      status: "reverted",
      patch,
    });
    return c.json({ ok: true });
  });

  api.post("/agent/test-trace", async (c) => {
    const body = (await c.req
      .json<{ environment?: string; multiEnv?: boolean }>()
      .catch(() => ({}))) as { environment?: string; multiEnv?: boolean };
    const result = await emitTestTraces({
      db,
      bus,
      environment: body.environment,
      multiEnv: body.multiEnv ?? body.environment == null,
    });
    return c.json(result);
  });

  api.get("/monitors", (c) => {
    const cfg = runtime.alertsConfig;
    const statuses = runtime.watchdog?.getStatuses() ?? [];
    const statusById = new Map(statuses.map((s) => [s.id, s]));
    const monitors = (cfg?.monitors ?? []).map((m) => {
      const st = statusById.get(m.id);
      return {
        ...m,
        status: st?.status ?? "unknown",
        lastCheckAt: st?.lastCheckAt ?? null,
        consecutiveFailures: st?.consecutiveFailures ?? 0,
        lastError: st?.lastError ?? null,
        lastAlertAt: st?.lastAlertAt ?? null,
      };
    });
    return c.json({
      items: monitors,
      channels: cfg ? Object.keys(cfg.channels) : [],
      uiBaseUrl: cfg?.uiBaseUrl ?? null,
      sourcePath: cfg?.sourcePath ?? null,
    });
  });

  api.post("/alerts/test", async (c) => {
    const body = (await c.req
      .json<{ channel?: string; dryRun?: boolean }>()
      .catch(() => ({}))) as { channel?: string; dryRun?: boolean };
    const cfg = runtime.alertsConfig;
    if (!cfg || !Object.keys(cfg.channels).length) {
      return c.json(
        { error: "no alerts channels configured — run `mole alerts init`" },
        400
      );
    }
    const dryRun = Boolean(body.dryRun);
    const channel = body.channel ?? "all";
    const names =
      channel === "all" ? Object.keys(cfg.channels) : [channel];
    const results = [];
    for (const name of names) {
      const ch = cfg.channels[name];
      if (!ch) {
        results.push({
          ok: false,
          channelName: name,
          error: `unknown channel "${name}"`,
        });
        continue;
      }
      const msg = buildTestAlertMessage(name, cfg.uiBaseUrl);
      results.push(await sendAlert(name, ch, msg, { dryRun }));
    }
    return c.json({ dryRun, results });
  });

  return api;
}

export function createIngestHandler(db: MoleDb, bus: EventBus) {
  return async (c: {
    req: {
      header: (name: string) => string | undefined;
      arrayBuffer: () => Promise<ArrayBuffer>;
    };
    json: (data: unknown, status?: number) => Response;
  }) => {
    try {
      const contentType = c.req.header("content-type");
      const buf = await c.req.arrayBuffer();
      const payload = await parseOtlpBody(contentType, buf);
      const { filterSpansForIngest } = await import("../shared/span-filters.js");
      const spans = filterSpansForIngest(
        normalizeOtlpExport(payload, db.getCostModels())
      );
      if (!spans.length) return c.json({});
      // Redact for storage, insert first so tool_loop / error_burst see the batch,
      // then evaluate triggers on originals so pii_secret still matches raw secrets.
      const toStore = isRedactionEnabled()
        ? spans.map((s) => redactSpanForStorage(s).span)
        : spans;
      const result = db.ingestSpans(toStore);
      await evaluateTriggersForSpans(db, spans, bus);
      try {
        db.pruneToMaxSizeMb(
          Number(process.env.MOLE_MAX_DB_MB ?? 250) || 250
        );
      } catch {
        /* ignore */
      }
      for (const traceId of result.traceIds) {
        bus.emit("trace.ingested", { traceId, spanCount: result.spanCount });
      }
      // OTLP success response
      return c.json({});
    } catch (err) {
      return c.json({ error: String(err) }, 400);
    }
  };
}

export { newId };
