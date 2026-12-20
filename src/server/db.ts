import fs from "node:fs";
import path from "node:path";
import {
  DatabaseSync,
  type SQLInputValue,
  type SQLOutputValue,
  type StatementSync,
} from "node:sqlite";
import { DEFAULT_COST_MODELS } from "../shared/costs.js";
import { newId, nowIso } from "../shared/ids.js";
import type {
  AnalyticsSummary,
  AnnotationRow,
  CostModelRow,
  InsightRow,
  NormalizedSpan,
  SessionRow,
  SpanRow,
  TraceRow,
  TriggerRow,
  TriggerRunRow,
} from "../shared/types.js";

/** Coerce BigInt columns (e.g. *_time_ns) to number — matches better-sqlite3 ergonomics. */
function coerceValue(v: SQLOutputValue): unknown {
  return typeof v === "bigint" ? Number(v) : v;
}
function coerceRow(
  row: Record<string, SQLOutputValue> | undefined
): Record<string, unknown> | undefined {
  if (!row) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k] = coerceValue(v);
  return out;
}

export class MoleDb {
  /** Underlying Node built-in SQLite handle (no native addons / node-gyp). */
  readonly db: DatabaseSync;
  readonly path: string;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.path = dbPath;
    this.db = new DatabaseSync(dbPath);
    // Match prior better-sqlite3 pragmas via exec (DatabaseSync has no .pragma()).
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA synchronous = NORMAL");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.migrate();
  }

  /**
   * Prepare with bare named-parameter binding (`{ span_id }` ↔ `@span_id`)
   * and BigInt→number coercion for large INTEGER columns (nanosecond timestamps).
   */
  prepare(sql: string): StatementSync {
    const stmt = this.db.prepare(sql);
    stmt.setAllowBareNamedParameters(true);
    // Nanosecond epoch values exceed Number.MAX_SAFE_INTEGER — read as BigInt first.
    stmt.setReadBigInts(true);
    const origGet = stmt.get.bind(stmt);
    const origAll = stmt.all.bind(stmt);
    stmt.get = ((...args: Parameters<StatementSync["get"]>) =>
      coerceRow(origGet(...args))) as StatementSync["get"];
    stmt.all = ((...args: Parameters<StatementSync["all"]>) =>
      origAll(...args).map((r) => coerceRow(r)!)) as StatementSync["all"];
    return stmt;
  }

  /** Synchronous transaction helper (DatabaseSync has no .transaction()). */
  withTransaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* ignore */
      }
      throw err;
    }
  }

  close(): void {
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {
      /* ignore */
    }
    this.db.close();
  }

  healthCheck(): { ok: boolean; traces: number; spans: number } {
    const traces = this.prepare("SELECT COUNT(*) AS c FROM traces").get() as { c: number };
    const spans = this.prepare("SELECT COUNT(*) AS c FROM spans").get() as { c: number };
    this.prepare("SELECT 1").get();
    return { ok: true, traces: traces.c, spans: spans.c };
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS traces (
        trace_id            TEXT PRIMARY KEY,
        service_name        TEXT,
        project_name        TEXT,
        session_id          TEXT,
        environment         TEXT NOT NULL DEFAULT 'dev',
        root_span_name      TEXT,
        start_time_ns       INTEGER NOT NULL,
        end_time_ns         INTEGER NOT NULL,
        duration_ms         REAL NOT NULL,
        span_count          INTEGER NOT NULL DEFAULT 1,
        status              TEXT NOT NULL,
        total_input_tokens  INTEGER NOT NULL DEFAULT 0,
        total_output_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens        INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd  REAL NOT NULL DEFAULT 0,
        models_json         TEXT NOT NULL DEFAULT '[]',
        has_error           INTEGER NOT NULL DEFAULT 0,
        updated_at          TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS spans (
        span_id           TEXT PRIMARY KEY,
        trace_id          TEXT NOT NULL REFERENCES traces(trace_id) ON DELETE CASCADE,
        parent_span_id    TEXT,
        name              TEXT NOT NULL,
        span_kind         TEXT NOT NULL DEFAULT 'internal',
        service_name      TEXT,
        project_name      TEXT,
        session_id        TEXT,
        environment       TEXT NOT NULL DEFAULT 'dev',
        start_time_ns     INTEGER NOT NULL,
        end_time_ns       INTEGER NOT NULL,
        duration_ms       REAL NOT NULL,
        status_code       TEXT NOT NULL,
        status_message    TEXT,
        model             TEXT,
        provider          TEXT,
        input_tokens      INTEGER,
        output_tokens     INTEGER,
        total_tokens      INTEGER,
        estimated_cost_usd REAL,
        input_preview     TEXT,
        output_preview    TEXT,
        attributes_json   TEXT NOT NULL,
        events_json       TEXT NOT NULL DEFAULT '[]',
        resource_json     TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS sessions (
        session_id         TEXT PRIMARY KEY,
        project_name       TEXT,
        service_name       TEXT,
        environment        TEXT NOT NULL DEFAULT 'dev',
        trace_count        INTEGER NOT NULL DEFAULT 0,
        span_count         INTEGER NOT NULL DEFAULT 0,
        start_time_ns      INTEGER NOT NULL,
        end_time_ns        INTEGER NOT NULL,
        has_error          INTEGER NOT NULL DEFAULT 0,
        total_tokens       INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        updated_at         TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS annotations (
        id             TEXT PRIMARY KEY,
        span_id        TEXT NOT NULL REFERENCES spans(span_id) ON DELETE CASCADE,
        trace_id       TEXT NOT NULL,
        label          TEXT,
        score          REAL,
        note           TEXT,
        annotator_kind TEXT NOT NULL DEFAULT 'human',
        created_at     TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS triggers (
        id                 TEXT PRIMARY KEY,
        name               TEXT NOT NULL,
        enabled            INTEGER NOT NULL DEFAULT 1,
        match_json         TEXT NOT NULL,
        action_type        TEXT NOT NULL,
        action_config_json TEXT NOT NULL,
        cooldown_sec       INTEGER NOT NULL DEFAULT 60,
        last_fired_at      TEXT,
        created_at         TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS trigger_runs (
        id          TEXT PRIMARY KEY,
        trigger_id  TEXT NOT NULL REFERENCES triggers(id) ON DELETE CASCADE,
        trace_id    TEXT,
        span_id     TEXT,
        status      TEXT NOT NULL,
        output_json TEXT,
        fired_at    TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS repo_scans (
        id            TEXT PRIMARY KEY,
        repo_path     TEXT NOT NULL,
        detected_json TEXT NOT NULL,
        status        TEXT NOT NULL,
        patch_json    TEXT,
        updated_at    TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS insights (
        id          TEXT PRIMARY KEY,
        kind        TEXT NOT NULL,
        title       TEXT NOT NULL,
        body        TEXT NOT NULL,
        severity    TEXT NOT NULL DEFAULT 'info',
        trace_id    TEXT,
        span_id     TEXT,
        environment TEXT,
        created_at  TEXT NOT NULL,
        read        INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS cost_models (
        id            TEXT PRIMARY KEY,
        model_pattern TEXT NOT NULL UNIQUE,
        input_per_1m  REAL NOT NULL,
        output_per_1m REAL NOT NULL,
        updated_at    TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_traces_start ON traces(start_time_ns DESC);
      CREATE INDEX IF NOT EXISTS idx_traces_service_error ON traces(service_name, has_error, start_time_ns DESC);
      CREATE INDEX IF NOT EXISTS idx_traces_env ON traces(environment, start_time_ns DESC);
      CREATE INDEX IF NOT EXISTS idx_traces_session ON traces(session_id, start_time_ns DESC);
      CREATE INDEX IF NOT EXISTS idx_spans_trace ON spans(trace_id, start_time_ns ASC);
      CREATE INDEX IF NOT EXISTS idx_spans_kind_status ON spans(span_kind, status_code);
      CREATE INDEX IF NOT EXISTS idx_spans_env ON spans(environment, start_time_ns DESC);
      CREATE INDEX IF NOT EXISTS idx_spans_session ON spans(session_id);
      CREATE INDEX IF NOT EXISTS idx_trigger_runs_trigger ON trigger_runs(trigger_id, fired_at DESC);
      CREATE INDEX IF NOT EXISTS idx_insights_created ON insights(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_annotations_span ON annotations(span_id);
    `);

    const count = this.prepare("SELECT COUNT(*) AS c FROM cost_models").get() as { c: number };
    if (count.c === 0) {
      const ins = this.prepare(
        `INSERT INTO cost_models (id, model_pattern, input_per_1m, output_per_1m, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      );
      const ts = nowIso();
      for (const m of DEFAULT_COST_MODELS) {
        ins.run(newId("cost"), m.model_pattern, m.input_per_1m, m.output_per_1m, ts);
      }
    }

    // Seed useful default triggers once
    const tCount = this.prepare("SELECT COUNT(*) AS c FROM triggers").get() as { c: number };
    if (tCount.c === 0) {
      const seed = this.prepare(
        `INSERT INTO triggers (id, name, enabled, match_json, action_type, action_config_json, cooldown_sec, created_at)
         VALUES (?, ?, 1, ?, 'notify_ui', '{}', ?, ?)`
      );
      const ts = nowIso();
      seed.run(
        newId("trg"),
        "Prod error burst",
        JSON.stringify({ rule: "error_burst", environment: "prod", threshold: 3, window_sec: 120 }),
        60,
        ts
      );
      seed.run(
        newId("trg"),
        "Latency spike",
        JSON.stringify({ rule: "latency_spike", min_duration_ms: 5000, span_kind: "llm" }),
        120,
        ts
      );
      seed.run(
        newId("trg"),
        "Token budget",
        JSON.stringify({ rule: "token_budget", min_tokens: 8000 }),
        180,
        ts
      );
      seed.run(
        newId("trg"),
        "Tool call loop",
        JSON.stringify({ rule: "tool_loop", threshold: 4 }),
        90,
        ts
      );
      seed.run(
        newId("trg"),
        "PII / secret pattern",
        JSON.stringify({ rule: "pii_secret" }),
        300,
        ts
      );
    }
  }

  getCostModels(): CostModelRow[] {
    return this
      .prepare("SELECT * FROM cost_models ORDER BY model_pattern ASC")
      .all() as unknown as CostModelRow[];
  }

  upsertCostModel(pattern: string, inputPer1m: number, outputPer1m: number): CostModelRow {
    const existing = this
      .prepare("SELECT * FROM cost_models WHERE model_pattern = ?")
      .get(pattern) as unknown as CostModelRow | undefined;
    const ts = nowIso();
    if (existing) {
      this
        .prepare(
          `UPDATE cost_models SET input_per_1m = ?, output_per_1m = ?, updated_at = ? WHERE id = ?`
        )
        .run(inputPer1m, outputPer1m, ts, existing.id);
      return { ...existing, input_per_1m: inputPer1m, output_per_1m: outputPer1m, updated_at: ts };
    }
    const row: CostModelRow = {
      id: newId("cost"),
      model_pattern: pattern,
      input_per_1m: inputPer1m,
      output_per_1m: outputPer1m,
      updated_at: ts,
    };
    this
      .prepare(
        `INSERT INTO cost_models (id, model_pattern, input_per_1m, output_per_1m, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(row.id, row.model_pattern, row.input_per_1m, row.output_per_1m, row.updated_at);
    return row;
  }

  ingestSpans(spans: NormalizedSpan[]): { traceIds: string[]; spanCount: number } {
    if (spans.length === 0) return { traceIds: [], spanCount: 0 };

    const insertSpan = this.prepare(`
      INSERT INTO spans (
        span_id, trace_id, parent_span_id, name, span_kind, service_name, project_name,
        session_id, environment, start_time_ns, end_time_ns, duration_ms, status_code,
        status_message, model, provider, input_tokens, output_tokens, total_tokens,
        estimated_cost_usd, input_preview, output_preview, attributes_json, events_json, resource_json
      ) VALUES (
        @span_id, @trace_id, @parent_span_id, @name, @span_kind, @service_name, @project_name,
        @session_id, @environment, @start_time_ns, @end_time_ns, @duration_ms, @status_code,
        @status_message, @model, @provider, @input_tokens, @output_tokens, @total_tokens,
        @estimated_cost_usd, @input_preview, @output_preview, @attributes_json, @events_json, @resource_json
      )
      ON CONFLICT(span_id) DO UPDATE SET
        name=excluded.name,
        span_kind=excluded.span_kind,
        status_code=excluded.status_code,
        status_message=excluded.status_message,
        model=excluded.model,
        provider=excluded.provider,
        input_tokens=excluded.input_tokens,
        output_tokens=excluded.output_tokens,
        total_tokens=excluded.total_tokens,
        estimated_cost_usd=excluded.estimated_cost_usd,
        input_preview=excluded.input_preview,
        output_preview=excluded.output_preview,
        attributes_json=excluded.attributes_json,
        events_json=excluded.events_json,
        resource_json=excluded.resource_json,
        environment=excluded.environment,
        session_id=excluded.session_id,
        project_name=excluded.project_name,
        end_time_ns=excluded.end_time_ns,
        duration_ms=excluded.duration_ms
    `);

    const getTrace = this.prepare("SELECT * FROM traces WHERE trace_id = ?");
    const upsertTrace = this.prepare(`
      INSERT INTO traces (
        trace_id, service_name, project_name, session_id, environment, root_span_name,
        start_time_ns, end_time_ns, duration_ms, span_count, status,
        total_input_tokens, total_output_tokens, total_tokens, estimated_cost_usd,
        models_json, has_error, updated_at
      ) VALUES (
        @trace_id, @service_name, @project_name, @session_id, @environment, @root_span_name,
        @start_time_ns, @end_time_ns, @duration_ms, @span_count, @status,
        @total_input_tokens, @total_output_tokens, @total_tokens, @estimated_cost_usd,
        @models_json, @has_error, @updated_at
      )
      ON CONFLICT(trace_id) DO UPDATE SET
        service_name=COALESCE(excluded.service_name, traces.service_name),
        project_name=COALESCE(excluded.project_name, traces.project_name),
        session_id=COALESCE(excluded.session_id, traces.session_id),
        environment=excluded.environment,
        root_span_name=COALESCE(excluded.root_span_name, traces.root_span_name),
        start_time_ns=MIN(traces.start_time_ns, excluded.start_time_ns),
        end_time_ns=MAX(traces.end_time_ns, excluded.end_time_ns),
        duration_ms=(MAX(traces.end_time_ns, excluded.end_time_ns) - MIN(traces.start_time_ns, excluded.start_time_ns)) / 1e6,
        span_count=traces.span_count + excluded.span_count,
        status=CASE WHEN excluded.has_error=1 OR traces.has_error=1 THEN 'error' ELSE excluded.status END,
        total_input_tokens=traces.total_input_tokens + excluded.total_input_tokens,
        total_output_tokens=traces.total_output_tokens + excluded.total_output_tokens,
        total_tokens=traces.total_tokens + excluded.total_tokens,
        estimated_cost_usd=traces.estimated_cost_usd + excluded.estimated_cost_usd,
        models_json=excluded.models_json,
        has_error=MAX(traces.has_error, excluded.has_error),
        updated_at=excluded.updated_at
    `);

    const upsertSession = this.prepare(`
      INSERT INTO sessions (
        session_id, project_name, service_name, environment, trace_count, span_count,
        start_time_ns, end_time_ns, has_error, total_tokens, estimated_cost_usd, updated_at
      ) VALUES (
        @session_id, @project_name, @service_name, @environment, @trace_count, @span_count,
        @start_time_ns, @end_time_ns, @has_error, @total_tokens, @estimated_cost_usd, @updated_at
      )
      ON CONFLICT(session_id) DO UPDATE SET
        project_name=COALESCE(excluded.project_name, sessions.project_name),
        service_name=COALESCE(excluded.service_name, sessions.service_name),
        environment=excluded.environment,
        span_count=sessions.span_count + excluded.span_count,
        start_time_ns=MIN(sessions.start_time_ns, excluded.start_time_ns),
        end_time_ns=MAX(sessions.end_time_ns, excluded.end_time_ns),
        has_error=MAX(sessions.has_error, excluded.has_error),
        total_tokens=sessions.total_tokens + excluded.total_tokens,
        estimated_cost_usd=sessions.estimated_cost_usd + excluded.estimated_cost_usd,
        updated_at=excluded.updated_at
    `);

    const byTrace = new Map<string, NormalizedSpan[]>();
    for (const s of spans) {
      const list = byTrace.get(s.traceId) ?? [];
      list.push(s);
      byTrace.set(s.traceId, list);
    }

    const ensureTrace = this.prepare(`
      INSERT INTO traces (
        trace_id, service_name, project_name, session_id, environment, root_span_name,
        start_time_ns, end_time_ns, duration_ms, span_count, status,
        total_input_tokens, total_output_tokens, total_tokens, estimated_cost_usd,
        models_json, has_error, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'unset', 0, 0, 0, 0, '[]', 0, ?)
      ON CONFLICT(trace_id) DO NOTHING
    `);

    this.withTransaction(() => {
      for (const [traceId, group] of byTrace) {
        const seed = group[0]!;
        const seedStart = Math.min(...group.map((x) => x.startTimeNs));
        const seedEnd = Math.max(...group.map((x) => x.endTimeNs));
        ensureTrace.run(
          traceId,
          seed.serviceName,
          seed.projectName,
          seed.sessionId,
          seed.environment,
          seed.name,
          seedStart,
          seedEnd,
          nowIso()
        );

        for (const s of group) {
          insertSpan.run({
            span_id: s.spanId,
            trace_id: s.traceId,
            parent_span_id: s.parentSpanId,
            name: s.name,
            span_kind: s.spanKind,
            service_name: s.serviceName,
            project_name: s.projectName,
            session_id: s.sessionId,
            environment: s.environment,
            start_time_ns: s.startTimeNs,
            end_time_ns: s.endTimeNs,
            duration_ms: s.durationMs,
            status_code: s.statusCode,
            status_message: s.statusMessage,
            model: s.model,
            provider: s.provider,
            input_tokens: s.inputTokens,
            output_tokens: s.outputTokens,
            total_tokens: s.totalTokens,
            estimated_cost_usd: s.estimatedCostUsd,
            input_preview: s.inputPreview,
            output_preview: s.outputPreview,
            attributes_json: JSON.stringify(s.attributes).slice(0, 200_000),
            events_json: JSON.stringify(s.events).slice(0, 100_000),
            resource_json: JSON.stringify(s.resource).slice(0, 50_000),
          });
        }

        const existing = getTrace.get(traceId) as unknown as TraceRow | undefined;
        const allSpans = this
          .prepare("SELECT * FROM spans WHERE trace_id = ? ORDER BY start_time_ns ASC")
          .all(traceId) as unknown as SpanRow[];

        const root =
          allSpans.find((x) => !x.parent_span_id) ??
          allSpans.reduce((a, b) => (a.start_time_ns <= b.start_time_ns ? a : b));
        const start = Math.min(...allSpans.map((x) => x.start_time_ns));
        const end = Math.max(...allSpans.map((x) => x.end_time_ns));
        const models = [
          ...new Set(allSpans.map((x) => x.model).filter(Boolean) as string[]),
        ];
        const hasError = allSpans.some((x) => x.status_code === "error") ? 1 : 0;
        const inputSum = allSpans.reduce((a, x) => a + (x.input_tokens ?? 0), 0);
        const outputSum = allSpans.reduce((a, x) => a + (x.output_tokens ?? 0), 0);
        const costSum = allSpans.reduce((a, x) => a + (x.estimated_cost_usd ?? 0), 0);
        const env =
          allSpans.find((x) => x.environment)?.environment ??
          group[0]?.environment ??
          "dev";
        const sessionId =
          allSpans.find((x) => x.session_id)?.session_id ?? group[0]?.sessionId ?? null;
        const project =
          allSpans.find((x) => x.project_name)?.project_name ??
          group[0]?.projectName ??
          null;
        const service =
          allSpans.find((x) => x.service_name)?.service_name ??
          group[0]?.serviceName ??
          null;

        // For upsert incremental math: pass delta from this batch only when existing
        const batchInput = group.reduce((a, x) => a + (x.inputTokens ?? 0), 0);
        const batchOutput = group.reduce((a, x) => a + (x.outputTokens ?? 0), 0);
        const batchCost = group.reduce((a, x) => a + (x.estimatedCostUsd ?? 0), 0);
        const batchError = group.some((x) => x.statusCode === "error") ? 1 : 0;

        if (existing) {
          // Recompute absolute from all spans to avoid double-count on conflict updates
          this
            .prepare(
              `UPDATE traces SET
                service_name=?, project_name=?, session_id=?, environment=?, root_span_name=?,
                start_time_ns=?, end_time_ns=?, duration_ms=?, span_count=?, status=?,
                total_input_tokens=?, total_output_tokens=?, total_tokens=?, estimated_cost_usd=?,
                models_json=?, has_error=?, updated_at=?
               WHERE trace_id=?`
            )
            .run(
              service,
              project,
              sessionId,
              env,
              root?.name ?? null,
              start,
              end,
              (end - start) / 1e6,
              allSpans.length,
              hasError ? "error" : root?.status_code ?? "ok",
              inputSum,
              outputSum,
              inputSum + outputSum,
              costSum,
              JSON.stringify(models),
              hasError,
              nowIso(),
              traceId
            );
        } else {
          upsertTrace.run({
            trace_id: traceId,
            service_name: service,
            project_name: project,
            session_id: sessionId,
            environment: env,
            root_span_name: root?.name ?? group[0]?.name ?? null,
            start_time_ns: start,
            end_time_ns: end,
            duration_ms: (end - start) / 1e6,
            span_count: group.length,
            status: batchError ? "error" : group[0]?.statusCode ?? "ok",
            total_input_tokens: batchInput,
            total_output_tokens: batchOutput,
            total_tokens: batchInput + batchOutput,
            estimated_cost_usd: batchCost,
            models_json: JSON.stringify(models),
            has_error: batchError,
            updated_at: nowIso(),
          });
        }

        if (sessionId) {
          const sessionSpans = this
            .prepare("SELECT * FROM spans WHERE session_id = ?")
            .all(sessionId) as unknown as SpanRow[];
          const sessionTraces = this
            .prepare("SELECT DISTINCT trace_id FROM spans WHERE session_id = ?")
            .all(sessionId) as Array<{ trace_id: string }>;
          const sStart = Math.min(...sessionSpans.map((x) => x.start_time_ns));
          const sEnd = Math.max(...sessionSpans.map((x) => x.end_time_ns));
          upsertSession.run({
            session_id: sessionId,
            project_name: project,
            service_name: service,
            environment: env,
            trace_count: sessionTraces.length,
            span_count: sessionSpans.length,
            start_time_ns: sStart,
            end_time_ns: sEnd,
            has_error: sessionSpans.some((x) => x.status_code === "error") ? 1 : 0,
            total_tokens: sessionSpans.reduce((a, x) => a + (x.total_tokens ?? 0), 0),
            estimated_cost_usd: sessionSpans.reduce(
              (a, x) => a + (x.estimated_cost_usd ?? 0),
              0
            ),
            updated_at: nowIso(),
          });
          // Fix upsert double-count: rewrite absolute values
          this
            .prepare(
              `UPDATE sessions SET
                trace_count=?, span_count=?, start_time_ns=?, end_time_ns=?,
                has_error=?, total_tokens=?, estimated_cost_usd=?, updated_at=?
               WHERE session_id=?`
            )
            .run(
              sessionTraces.length,
              sessionSpans.length,
              sStart,
              sEnd,
              sessionSpans.some((x) => x.status_code === "error") ? 1 : 0,
              sessionSpans.reduce((a, x) => a + (x.total_tokens ?? 0), 0),
              sessionSpans.reduce((a, x) => a + (x.estimated_cost_usd ?? 0), 0),
              nowIso(),
              sessionId
            );
        }
      }
    });

    return { traceIds: [...byTrace.keys()], spanCount: spans.length };
  }

  listTraces(opts: {
    service?: string;
    status?: string;
    model?: string;
    q?: string;
    project?: string;
    session?: string;
    environment?: string;
    kind?: string;
    limit?: number;
    cursor?: number;
  }): {
    items: Array<
      TraceRow & { match_reason?: string | null; match_snippet?: string | null }
    >;
    nextCursor: number | null;
  } {
    const limit = Math.min(opts.limit ?? 50, 200);
    const cursor = opts.cursor ?? 0;
    const where: string[] = [];
    const params: SQLInputValue[] = [];

    if (opts.service) {
      where.push("service_name = ?");
      params.push(opts.service);
    }
    if (opts.project) {
      where.push("project_name = ?");
      params.push(opts.project);
    }
    if (opts.session) {
      where.push("session_id = ?");
      params.push(opts.session);
    }
    if (opts.environment && opts.environment !== "all") {
      where.push("environment = ?");
      params.push(opts.environment);
    }
    if (opts.status === "error") {
      where.push("has_error = 1");
    } else if (opts.status === "ok") {
      where.push("has_error = 0");
    }
    if (opts.model) {
      where.push("models_json LIKE ?");
      params.push(`%${opts.model}%`);
    }
    if (opts.q) {
      const like = `%${opts.q}%`;
      // Search traces + nested span name / error / attributes / payloads.
      where.push(
        `(
          root_span_name LIKE ? OR trace_id LIKE ? OR service_name LIKE ?
          OR project_name LIKE ? OR session_id LIKE ?
          OR EXISTS (
            SELECT 1 FROM spans s
            WHERE s.trace_id = traces.trace_id
              AND (
                s.name LIKE ?
                OR IFNULL(s.status_message, '') LIKE ?
                OR s.attributes_json LIKE ?
                OR IFNULL(s.input_preview, '') LIKE ?
                OR IFNULL(s.output_preview, '') LIKE ?
              )
          )
        )`
      );
      params.push(like, like, like, like, like, like, like, like, like, like);
    }
    if (opts.kind) {
      where.push(
        `EXISTS (SELECT 1 FROM spans s WHERE s.trace_id = traces.trace_id AND s.span_kind = ?)`
      );
      params.push(opts.kind);
    }

    const sql = `
      SELECT * FROM traces
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY start_time_ns DESC
      LIMIT ? OFFSET ?
    `;
    params.push(limit + 1, cursor);
    const rows = this.prepare(sql).all(...params) as unknown as TraceRow[];
    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const items = opts.q
      ? sliced.map((row) => {
          const match = this.findTraceMatch(row.trace_id, opts.q!);
          return {
            ...row,
            match_reason: match?.reason ?? null,
            match_snippet: match?.snippet ?? null,
          };
        })
      : sliced.map((row) => ({ ...row, match_reason: null, match_snippet: null }));
    return {
      items,
      nextCursor: hasMore ? cursor + limit : null,
    };
  }

  /** Locate a human-readable match reason/snippet for a search query. */
  findTraceMatch(
    traceId: string,
    q: string
  ): { reason: string; snippet: string } | null {
    const needle = q.toLowerCase();
    const trace = this.prepare("SELECT * FROM traces WHERE trace_id = ?").get(
      traceId
    ) as TraceRow | undefined;
    if (!trace) return null;

    const check = (
      reason: string,
      value: string | null | undefined,
      max = 120
    ): { reason: string; snippet: string } | null => {
      if (!value) return null;
      const idx = value.toLowerCase().indexOf(needle);
      if (idx < 0) return null;
      const start = Math.max(0, idx - 24);
      const end = Math.min(value.length, idx + needle.length + 48);
      let snippet = value.slice(start, end).replace(/\s+/g, " ");
      if (start > 0) snippet = `…${snippet}`;
      if (end < value.length) snippet = `${snippet}…`;
      if (snippet.length > max) snippet = `${snippet.slice(0, max)}…`;
      return { reason, snippet };
    };

    for (const [reason, value] of [
      ["trace_id", trace.trace_id],
      ["session_id", trace.session_id],
      ["service_name", trace.service_name],
      ["root_span_name", trace.root_span_name],
      ["project_name", trace.project_name],
    ] as const) {
      const hit = check(reason, value);
      if (hit) return hit;
    }

    const spans = this
      .prepare(
        `SELECT name, status_message, attributes_json, input_preview, output_preview
         FROM spans WHERE trace_id = ? ORDER BY start_time_ns ASC`
      )
      .all(traceId) as Array<{
      name: string;
      status_message: string | null;
      attributes_json: string;
      input_preview: string | null;
      output_preview: string | null;
    }>;

    for (const span of spans) {
      for (const [reason, value] of [
        ["span.name", span.name],
        ["span.error_message", span.status_message],
        ["span.attributes", span.attributes_json],
        ["span.input", span.input_preview],
        ["span.output", span.output_preview],
      ] as const) {
        const hit = check(reason, value);
        if (hit) return hit;
      }
    }
    return { reason: "trace", snippet: q };
  }

  getTrace(traceId: string): { trace: TraceRow; spans: SpanRow[] } | null {
    const trace = this.prepare("SELECT * FROM traces WHERE trace_id = ?").get(traceId) as
      | TraceRow
      | undefined;
    if (!trace) return null;
    const spans = this
      .prepare("SELECT * FROM spans WHERE trace_id = ? ORDER BY start_time_ns ASC")
      .all(traceId) as unknown as SpanRow[];
    return { trace, spans };
  }

  getSpan(spanId: string): SpanRow | null {
    return (
      (this.prepare("SELECT * FROM spans WHERE span_id = ?").get(spanId) as unknown as SpanRow) ?? null
    );
  }

  /** Latest span end timestamp (ns), optionally filtered by service / environment. */
  getLatestSpanTimestamp(opts: {
    serviceName?: string;
    environment?: string;
  } = {}): { endTimeNs: number; traceId: string; spanId: string } | null {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (opts.serviceName) {
      where.push("service_name = ?");
      params.push(opts.serviceName);
    }
    if (opts.environment) {
      where.push("environment = ?");
      params.push(opts.environment);
    }
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const row = this
      .prepare(
        `SELECT end_time_ns, trace_id, span_id FROM spans ${w} ORDER BY end_time_ns DESC LIMIT 1`
      )
      .get(...params) as
      | { end_time_ns: number; trace_id: string; span_id: string }
      | undefined;
    if (!row) return null;
    return {
      endTimeNs: row.end_time_ns,
      traceId: row.trace_id,
      spanId: row.span_id,
    };
  }

  clearTraces(): void {
    this.db.exec("DELETE FROM annotations; DELETE FROM spans; DELETE FROM traces; DELETE FROM sessions;");
  }

  listSessions(opts: {
    environment?: string;
    project?: string;
    limit?: number;
  }): SessionRow[] {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (opts.environment && opts.environment !== "all") {
      where.push("environment = ?");
      params.push(opts.environment);
    }
    if (opts.project) {
      where.push("project_name = ?");
      params.push(opts.project);
    }
    const limit = Math.min(opts.limit ?? 50, 200);
    params.push(limit);
    return this
      .prepare(
        `SELECT * FROM sessions
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY updated_at DESC LIMIT ?`
      )
      .all(...params) as unknown as SessionRow[];
  }

  addAnnotation(input: {
    spanId: string;
    traceId: string;
    label?: string;
    score?: number;
    note?: string;
    annotatorKind?: string;
  }): AnnotationRow {
    const row: AnnotationRow = {
      id: newId("ann"),
      span_id: input.spanId,
      trace_id: input.traceId,
      label: input.label ?? null,
      score: input.score ?? null,
      note: input.note ?? null,
      annotator_kind: (input.annotatorKind as unknown as AnnotationRow["annotator_kind"]) ?? "human",
      created_at: nowIso(),
    };
    this
      .prepare(
        `INSERT INTO annotations (id, span_id, trace_id, label, score, note, annotator_kind, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.id,
        row.span_id,
        row.trace_id,
        row.label,
        row.score,
        row.note,
        row.annotator_kind,
        row.created_at
      );
    return row;
  }

  listAnnotations(spanId: string): AnnotationRow[] {
    return this
      .prepare("SELECT * FROM annotations WHERE span_id = ? ORDER BY created_at DESC")
      .all(spanId) as unknown as AnnotationRow[];
  }

  analytics(opts: { environment?: string; sinceNs?: number } = {}): AnalyticsSummary {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (opts.environment && opts.environment !== "all") {
      where.push("environment = ?");
      params.push(opts.environment);
    }
    if (opts.sinceNs) {
      where.push("start_time_ns >= ?");
      params.push(opts.sinceNs);
    }
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";

    const traces = this.prepare(`SELECT * FROM traces ${w}`).all(...params) as unknown as TraceRow[];
    const spans = this.prepare(`SELECT * FROM spans ${w}`).all(...params) as unknown as SpanRow[];

    const durations = traces.map((t) => t.duration_ms).sort((a, b) => a - b);
    const p = (arr: number[], q: number) =>
      arr.length === 0 ? 0 : arr[Math.min(arr.length - 1, Math.floor(arr.length * q))]!;

    const byModelMap = new Map<string, { count: number; tokens: number; cost: number }>();
    for (const s of spans) {
      if (!s.model) continue;
      const cur = byModelMap.get(s.model) ?? { count: 0, tokens: 0, cost: 0 };
      cur.count += 1;
      cur.tokens += s.total_tokens ?? 0;
      cur.cost += s.estimated_cost_usd ?? 0;
      byModelMap.set(s.model, cur);
    }

    const byKindMap = new Map<string, { count: number; errorCount: number; totalMs: number }>();
    for (const s of spans) {
      const cur = byKindMap.get(s.span_kind) ?? { count: 0, errorCount: 0, totalMs: 0 };
      cur.count += 1;
      if (s.status_code === "error") cur.errorCount += 1;
      cur.totalMs += s.duration_ms;
      byKindMap.set(s.span_kind, cur);
    }

    const byEnvMap = new Map<
      string,
      { count: number; errors: number; tokens: number; cost: number }
    >();
    for (const t of traces) {
      const cur = byEnvMap.get(t.environment) ?? { count: 0, errors: 0, tokens: 0, cost: 0 };
      cur.count += 1;
      if (t.has_error) cur.errors += 1;
      cur.tokens += t.total_tokens;
      cur.cost += t.estimated_cost_usd;
      byEnvMap.set(t.environment, cur);
    }

    const buckets = new Map<string, { count: number; errors: number }>();
    for (const t of traces) {
      const d = new Date(t.start_time_ns / 1e6);
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}T${String(d.getUTCHours()).padStart(2, "0")}:00Z`;
      const cur = buckets.get(key) ?? { count: 0, errors: 0 };
      cur.count += 1;
      if (t.has_error) cur.errors += 1;
      buckets.set(key, cur);
    }

    const errors = traces.filter((t) => t.has_error).length;

    return {
      totalTraces: traces.length,
      totalSpans: spans.length,
      errorRate: traces.length ? errors / traces.length : 0,
      p50LatencyMs: p(durations, 0.5),
      p95LatencyMs: p(durations, 0.95),
      totalTokens: traces.reduce((a, t) => a + t.total_tokens, 0),
      estimatedCostUsd: traces.reduce((a, t) => a + t.estimated_cost_usd, 0),
      byModel: [...byModelMap.entries()].map(([model, v]) => ({ model, ...v })),
      byKind: [...byKindMap.entries()].map(([kind, v]) => ({
        kind,
        count: v.count,
        errorCount: v.errorCount,
        avgMs: v.count ? v.totalMs / v.count : 0,
      })),
      byEnvironment: [...byEnvMap.entries()].map(([environment, v]) => ({
        environment,
        ...v,
      })),
      tracesOverTime: [...buckets.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([bucket, v]) => ({ bucket, ...v })),
    };
  }

  pruneOlderThan(days: number): { deletedTraces: number } {
    const cutoffNs = (Date.now() - days * 86_400_000) * 1e6;
    const del = this.prepare("DELETE FROM traces WHERE end_time_ns < ?").run(cutoffNs);
    this.prepare("DELETE FROM sessions WHERE end_time_ns < ?").run(cutoffNs);
    return { deletedTraces: Number(del.changes) };
  }

  /** Approximate on-disk size of the SQLite file in bytes. */
  dbFileSizeBytes(): number {
    try {
      return fs.statSync(this.path).size;
    } catch {
      return 0;
    }
  }

  /**
   * Prune oldest traces until DB file is under maxMb (default 250).
   * Deletes in batches of oldest traces by start_time_ns.
   */
  pruneToMaxSizeMb(maxMb = 250): { deletedTraces: number; sizeBytes: number } {
    const maxBytes = Math.max(1, maxMb) * 1024 * 1024;
    let deleted = 0;
    let guard = 0;
    while (this.dbFileSizeBytes() > maxBytes && guard < 50) {
      guard++;
      const oldest = this
        .prepare(
          `SELECT trace_id FROM traces ORDER BY start_time_ns ASC LIMIT 25`
        )
        .all() as unknown as Array<{ trace_id: string }>;
      if (!oldest.length) break;
      const del = this.prepare("DELETE FROM traces WHERE trace_id = ?");
      this.withTransaction(() => {
        for (const row of oldest) {
          del.run(row.trace_id);
          deleted += 1;
        }
      });
      try {
        this.db.exec("PRAGMA incremental_vacuum(100);");
      } catch {
        /* ignore */
      }
    }
    return { deletedTraces: deleted, sizeBytes: this.dbFileSizeBytes() };
  }

  // --- triggers / insights / repo scans ---

  listTriggers(): TriggerRow[] {
    return this
      .prepare("SELECT * FROM triggers ORDER BY created_at DESC")
      .all() as unknown as TriggerRow[];
  }

  getTrigger(id: string): TriggerRow | null {
    return (
      (this.prepare("SELECT * FROM triggers WHERE id = ?").get(id) as unknown as TriggerRow) ?? null
    );
  }

  createTrigger(input: {
    name: string;
    match: unknown;
    actionType: string;
    actionConfig?: unknown;
    cooldownSec?: number;
    enabled?: boolean;
  }): TriggerRow {
    const row: TriggerRow = {
      id: newId("trg"),
      name: input.name,
      enabled: input.enabled === false ? 0 : 1,
      match_json: JSON.stringify(input.match ?? {}),
      action_type: input.actionType as unknown as TriggerRow["action_type"],
      action_config_json: JSON.stringify(input.actionConfig ?? {}),
      cooldown_sec: input.cooldownSec ?? 60,
      last_fired_at: null,
      created_at: nowIso(),
    };
    this
      .prepare(
        `INSERT INTO triggers (id, name, enabled, match_json, action_type, action_config_json, cooldown_sec, last_fired_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.id,
        row.name,
        row.enabled,
        row.match_json,
        row.action_type,
        row.action_config_json,
        row.cooldown_sec,
        row.last_fired_at,
        row.created_at
      );
    return row;
  }

  updateTrigger(
    id: string,
    patch: Partial<{
      name: string;
      enabled: boolean;
      match: unknown;
      actionType: string;
      actionConfig: unknown;
      cooldownSec: number;
      lastFiredAt: string | null;
    }>
  ): TriggerRow | null {
    const cur = this.getTrigger(id);
    if (!cur) return null;
    const next: TriggerRow = {
      ...cur,
      name: patch.name ?? cur.name,
      enabled: patch.enabled === undefined ? cur.enabled : patch.enabled ? 1 : 0,
      match_json: patch.match !== undefined ? JSON.stringify(patch.match) : cur.match_json,
      action_type: (patch.actionType as unknown as TriggerRow["action_type"]) ?? cur.action_type,
      action_config_json:
        patch.actionConfig !== undefined
          ? JSON.stringify(patch.actionConfig)
          : cur.action_config_json,
      cooldown_sec: patch.cooldownSec ?? cur.cooldown_sec,
      last_fired_at:
        patch.lastFiredAt !== undefined ? patch.lastFiredAt : cur.last_fired_at,
    };
    this
      .prepare(
        `UPDATE triggers SET name=?, enabled=?, match_json=?, action_type=?, action_config_json=?, cooldown_sec=?, last_fired_at=? WHERE id=?`
      )
      .run(
        next.name,
        next.enabled,
        next.match_json,
        next.action_type,
        next.action_config_json,
        next.cooldown_sec,
        next.last_fired_at,
        id
      );
    return next;
  }

  deleteTrigger(id: string): boolean {
    return Number(this.prepare("DELETE FROM triggers WHERE id = ?").run(id).changes) > 0;
  }

  addTriggerRun(input: {
    triggerId: string;
    traceId?: string | null;
    spanId?: string | null;
    status: "ok" | "error" | "skipped";
    output?: unknown;
  }): TriggerRunRow {
    const row: TriggerRunRow = {
      id: newId("trun"),
      trigger_id: input.triggerId,
      trace_id: input.traceId ?? null,
      span_id: input.spanId ?? null,
      status: input.status,
      output_json: input.output != null ? JSON.stringify(input.output) : null,
      fired_at: nowIso(),
    };
    this
      .prepare(
        `INSERT INTO trigger_runs (id, trigger_id, trace_id, span_id, status, output_json, fired_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.id,
        row.trigger_id,
        row.trace_id,
        row.span_id,
        row.status,
        row.output_json,
        row.fired_at
      );
    return row;
  }

  listTriggerRuns(limit = 50): Array<
    TriggerRunRow & {
      traceId: string | null;
      spanId: string | null;
      createdAt: string;
      trigger_name: string | null;
    }
  > {
    const rows = this
      .prepare(
        `SELECT r.*, t.name AS trigger_name
         FROM trigger_runs r
         LEFT JOIN triggers t ON t.id = r.trigger_id
         ORDER BY r.fired_at DESC
         LIMIT ?`
      )
      .all(limit) as unknown as Array<
      TriggerRunRow & { trigger_name: string | null }
    >;
    return rows.map((r) => ({
      ...r,
      traceId: r.trace_id,
      spanId: r.span_id,
      createdAt: r.fired_at,
      trigger_name: r.trigger_name ?? null,
    }));
  }

  addInsight(input: {
    kind: string;
    title: string;
    body: string;
    severity?: InsightRow["severity"];
    traceId?: string | null;
    spanId?: string | null;
    environment?: string | null;
  }): InsightRow {
    const row: InsightRow = {
      id: newId("ins"),
      kind: input.kind,
      title: input.title,
      body: input.body,
      severity: input.severity ?? "info",
      trace_id: input.traceId ?? null,
      span_id: input.spanId ?? null,
      environment: input.environment ?? null,
      created_at: nowIso(),
      read: 0,
    };
    this
      .prepare(
        `INSERT INTO insights (id, kind, title, body, severity, trace_id, span_id, environment, created_at, read)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
      )
      .run(
        row.id,
        row.kind,
        row.title,
        row.body,
        row.severity,
        row.trace_id,
        row.span_id,
        row.environment,
        row.created_at
      );
    return row;
  }

  listInsights(limit = 50): InsightRow[] {
    return this
      .prepare("SELECT * FROM insights ORDER BY created_at DESC LIMIT ?")
      .all(limit) as unknown as InsightRow[];
  }

  saveRepoScan(input: {
    repoPath: string;
    detected: unknown;
    status: string;
    patch?: unknown;
  }): { id: string } {
    const existing = this
      .prepare("SELECT id FROM repo_scans WHERE repo_path = ? ORDER BY updated_at DESC LIMIT 1")
      .get(input.repoPath) as { id: string } | undefined;
    const id = existing?.id ?? newId("scan");
    const ts = nowIso();
    if (existing) {
      this
        .prepare(
          `UPDATE repo_scans SET detected_json=?, status=?, patch_json=?, updated_at=? WHERE id=?`
        )
        .run(
          JSON.stringify(input.detected),
          input.status,
          input.patch != null ? JSON.stringify(input.patch) : null,
          ts,
          id
        );
    } else {
      this
        .prepare(
          `INSERT INTO repo_scans (id, repo_path, detected_json, status, patch_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.repoPath,
          JSON.stringify(input.detected),
          input.status,
          input.patch != null ? JSON.stringify(input.patch) : null,
          ts
        );
    }
    return { id };
  }

  getLatestRepoScan(repoPath: string): {
    id: string;
    repo_path: string;
    detected_json: string;
    status: string;
    patch_json: string | null;
    updated_at: string;
  } | null {
    return (
      (this
        .prepare(
          "SELECT * FROM repo_scans WHERE repo_path = ? ORDER BY updated_at DESC LIMIT 1"
        )
        .get(repoPath) as {
        id: string;
        repo_path: string;
        detected_json: string;
        status: string;
        patch_json: string | null;
        updated_at: string;
      }) ?? null
    );
  }

  countRecentErrors(opts: {
    environment?: string;
    windowSec: number;
  }): number {
    const since = (Date.now() - opts.windowSec * 1000) * 1e6;
    if (opts.environment) {
      return (
        this
          .prepare(
            `SELECT COUNT(*) AS c FROM spans WHERE status_code='error' AND start_time_ns >= ? AND environment = ?`
          )
          .get(since, opts.environment) as { c: number }
      ).c;
    }
    return (
      this
        .prepare(`SELECT COUNT(*) AS c FROM spans WHERE status_code='error' AND start_time_ns >= ?`)
        .get(since) as { c: number }
    ).c;
  }

  countToolCallsInTrace(traceId: string, toolName?: string): number {
    if (toolName) {
      return (
        this
          .prepare(
            `SELECT COUNT(*) AS c FROM spans WHERE trace_id=? AND span_kind='tool' AND name=?`
          )
          .get(traceId, toolName) as { c: number }
      ).c;
    }
    return (
      this
        .prepare(`SELECT COUNT(*) AS c FROM spans WHERE trace_id=? AND span_kind='tool'`)
        .get(traceId) as { c: number }
    ).c;
  }
}
