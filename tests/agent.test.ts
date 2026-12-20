import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanRepo } from "../src/agent/scanner.js";
import {
  applyInstrumentation,
  previewInstrumentation,
  undoInstrumentation,
} from "../src/agent/patcher.js";
import { MoleDb } from "../src/server/db.js";
import { EventBus } from "../src/server/sse.js";
import { evaluateTriggersForSpans, matchSpan } from "../src/agent/triggers.js";
import { normalizeOtlpExport } from "../src/server/otlp.js";
import { buildTestTracePayloads } from "../src/server/test-trace.js";
import type { NormalizedSpan } from "../src/shared/types.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

describe("repo scanner", () => {
  it("detects TS OpenAI + Vercel AI SDK fixtures", () => {
    const profile = scanRepo(path.join(process.cwd(), "tests/fixtures/ts-openai"));
    expect(profile.languages).toContain("typescript");
    const names = profile.sdks.map((s) => s.name);
    expect(names).toContain("openai");
    expect(names).toContain("vercel-ai");
    expect(profile.callSites.some((c) => c.sdkHint === "openai")).toBe(true);
    expect(profile.entrypoints.length).toBeGreaterThan(0);
  });

  it("detects Python Anthropic + LangChain fixtures", () => {
    const profile = scanRepo(path.join(process.cwd(), "tests/fixtures/py-anthropic"));
    expect(profile.languages).toContain("python");
    const names = profile.sdks.map((s) => s.name);
    expect(names).toContain("anthropic");
    expect(names).toContain("langchain");
    expect(profile.callSites.some((c) => c.file.endsWith("main.py"))).toBe(true);
  });
});

describe("mole init + undo", () => {
  it("previews and applies/reverts bootstrap without clobber surprises", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mole-init-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "tmp",
        main: "src/index.ts",
        dependencies: { openai: "^4.0.0" },
      })
    );
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(
      path.join(dir, "src/index.ts"),
      `export async function main() {\n  return "ok";\n}\n`
    );

    const preview = previewInstrumentation(dir);
    expect(preview.unifiedDiff).toContain("mole_tracing.ts");
    expect(preview.unifiedDiff).toContain("initMoleTracing");

    const applied = applyInstrumentation(dir);
    expect(fs.existsSync(path.join(dir, "src/mole_tracing.ts"))).toBe(true);
    const entry = fs.readFileSync(path.join(dir, "src/index.ts"), "utf8");
    expect(entry).toContain("initMoleTracing");
    expect(entry).toContain('from "./mole_tracing.js"');

    undoInstrumentation(dir, applied);
    expect(fs.existsSync(path.join(dir, "src/mole_tracing.ts"))).toBe(false);
    expect(fs.readFileSync(path.join(dir, "src/index.ts"), "utf8")).toBe(
      `export async function main() {\n  return "ok";\n}\n`
    );
  });

  it("applies python bootstrap for py repos", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mole-py-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, "requirements.txt"), "anthropic\n");
    fs.writeFileSync(path.join(dir, "main.py"), "def main():\n    return 1\n");

    const applied = applyInstrumentation(dir);
    expect(fs.existsSync(path.join(dir, "mole_tracing.py"))).toBe(true);
    expect(fs.readFileSync(path.join(dir, "main.py"), "utf8")).toContain("init_mole_tracing");
    undoInstrumentation(dir, applied);
    expect(fs.existsSync(path.join(dir, "mole_tracing.py"))).toBe(false);
  });
});

describe("triggers + cooldowns", () => {
  it("fires notify_ui and respects cooldown", async () => {
    const dbPath = path.join(os.tmpdir(), `mole-trg-${Date.now()}.db`);
    const db = new MoleDb(dbPath);
    cleanups.push(() => {
      db.close();
      try {
        fs.unlinkSync(dbPath);
      } catch {
        /* ignore */
      }
    });

    // Clear seeded triggers for isolation
    db.db.exec("DELETE FROM triggers; DELETE FROM trigger_runs; DELETE FROM insights;");
    const trg = db.createTrigger({
      name: "slow llm",
      match: { rule: "latency_spike", threshold: 100, span_kind: "llm" },
      actionType: "notify_ui",
      cooldownSec: 60,
    });

    const bus = new EventBus();
    const events: unknown[] = [];
    bus.add({
      id: "t",
      send: (e, d) => events.push({ e, d }),
      close: () => undefined,
    });

    const payloads = buildTestTracePayloads({ environment: "dev", multiEnv: false });
    const spans = normalizeOtlpExport(payloads[0]);
    db.ingestSpans(spans);

    const slow: NormalizedSpan = {
      ...spans.find((s) => s.spanKind === "llm")!,
      durationMs: 5000,
    };

    const fired1 = await evaluateTriggersForSpans(db, [slow], bus);
    expect(fired1.length).toBe(1);
    expect(db.listTriggerRuns().length).toBe(1);

    const fired2 = await evaluateTriggersForSpans(db, [slow], bus);
    expect(fired2.length).toBe(0);
    const runs = db.listTriggerRuns();
    expect(runs.some((r) => r.status === "skipped")).toBe(true);

    // env-scoped match
    expect(
      matchSpan(slow, { environment: "prod", rule: "latency_spike", threshold: 100 }, db)
    ).toBe(false);
    expect(
      matchSpan(
        { ...slow, environment: "prod" },
        { environment: "prod", rule: "latency_spike", threshold: 100 },
        db
      )
    ).toBe(true);

    void trg;
  });

  it("detects pii/secret patterns", async () => {
    const dbPath = path.join(os.tmpdir(), `mole-pii-${Date.now()}.db`);
    const db = new MoleDb(dbPath);
    cleanups.push(() => {
      db.close();
      try {
        fs.unlinkSync(dbPath);
      } catch {
        /* ignore */
      }
    });
    db.db.exec("DELETE FROM triggers;");
    db.createTrigger({
      name: "pii",
      match: { rule: "pii_secret" },
      actionType: "notify_ui",
      cooldownSec: 1,
    });
    const bus = new EventBus();
    const span: NormalizedSpan = {
      spanId: "1",
      traceId: "2",
      parentSpanId: null,
      name: "llm",
      spanKind: "llm",
      serviceName: "s",
      projectName: "p",
      sessionId: null,
      environment: "dev",
      startTimeNs: 1,
      endTimeNs: 2,
      durationMs: 1,
      statusCode: "ok",
      statusMessage: null,
      model: "gpt",
      provider: "openai",
      inputTokens: 1,
      outputTokens: 1,
      totalTokens: 2,
      estimatedCostUsd: 0,
      inputPreview: "key sk-abcdefghijklmnopqrstuvwxyz123456",
      outputPreview: "ok",
      attributes: {},
      events: [],
      resource: {},
    };
    const fired = await evaluateTriggersForSpans(db, [span], bus);
    expect(fired.length).toBe(1);
  });
});

describe("mole test payloads", () => {
  it("emits multi-env agent→retriever→llm→tool graph with error span", () => {
    const payloads = buildTestTracePayloads({ multiEnv: true });
    expect(payloads.length).toBe(2);
    const spans = payloads.flatMap((p) => normalizeOtlpExport(p));
    const kinds = new Set(spans.map((s) => s.spanKind));
    expect(kinds.has("agent")).toBe(true);
    expect(kinds.has("retriever")).toBe(true);
    expect(kinds.has("llm")).toBe(true);
    expect(kinds.has("tool")).toBe(true);
    expect(spans.some((s) => s.statusCode === "error")).toBe(true);
    expect(new Set(spans.map((s) => s.environment))).toEqual(new Set(["dev", "prod"]));
  });
});
