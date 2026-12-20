/**
 * Verification for LAMP pilot blockers fixed in v1.1.0.
 */
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyInstrumentation,
  ensureMoleGitignore,
  findGitRoot,
  previewInstrumentation,
  UndoBlockedError,
  undoInstrumentation,
} from "../src/agent/patcher.js";
import { getTsBootstrapSource } from "../src/agent/templates.js";
import { scanRepo } from "../src/agent/scanner.js";
import {
  findPiiKinds,
  isRedactionEnabled,
  redactSecrets,
  redactSpanForStorage,
} from "../src/agent/redact.js";
import { evaluateTriggersForSpans } from "../src/agent/triggers.js";
import { callMcpTool } from "../src/mcp/tools.js";
import { startMoleServer, type MoleServer } from "../src/server/app.js";
import { MoleDb } from "../src/server/db.js";
import { EventBus } from "../src/server/sse.js";
import type { NormalizedSpan } from "../src/shared/types.js";
import { execSync } from "node:child_process";

const require = createRequire(import.meta.url);
const TSX_LOADER = pathToFileURL(require.resolve("tsx/esm")).href;
const REPO_ROOT = process.cwd();

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  delete process.env.MOLE_REDACT_SECRETS;
  delete process.env.MOLE_MAX_DB_MB;
});

function tmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runWithTsx(
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}
): string {
  return execFileSync(process.execPath, ["--import", TSX_LOADER, ...args], {
    cwd: opts.cwd ?? REPO_ROOT,
    encoding: "utf8",
    env: { ...process.env, ...(opts.env ?? {}) },
  });
}

describe("P0: fail-open fire-and-forget export", () => {
  it("withMoleTrace returns in <50ms against a hanging collector", async () => {
    // Accept TCP, never reply — simulates blackhole collector.
    const server = createServer((_req, _res) => {
      /* hang forever — do not write a response */
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        })
    );
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("no port");
    const endpoint = `http://127.0.0.1:${addr.port}`;

    const dir = tmpDir("mole-hang-");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "hang",
        type: "module",
        main: "src/main.ts",
        dependencies: { openai: "^4.0.0" },
      })
    );
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/main.ts"), `export const x = 1;\n`);
    applyInstrumentation(dir, { mode: "selective", entry: "src/main.ts" });

    const runner = path.join(dir, "run-hang.mjs");
    fs.writeFileSync(
      runner,
      `
import { pathToFileURL } from "node:url";
process.env.MOLE_MODE = "selective";
process.env.MOLE_SAMPLE_RATE = "1";
process.env.MOLE_EXPORT_TIMEOUT_MS = "1500";
process.env.OTEL_EXPORTER_OTLP_ENDPOINT = ${JSON.stringify(endpoint)};
const { withMoleTrace, flushMoleSpans } = await import(pathToFileURL(${JSON.stringify(
        path.join(dir, "src/mole_tracing.ts")
      )}).href);
const t0 = Date.now();
const result = await withMoleTrace("fast", async () => "ok");
const elapsed = Date.now() - t0;
const flushStart = Date.now();
await flushMoleSpans(500);
const flushElapsed = Date.now() - flushStart;
console.log(JSON.stringify({ result, elapsed, flushElapsed }));
`
    );
    const out = runWithTsx([runner], { cwd: REPO_ROOT });
    const parsed = JSON.parse(out.split("\n").filter(Boolean).at(-1)!) as {
      result: string;
      elapsed: number;
      flushElapsed: number;
    };
    expect(parsed.result).toBe("ok");
    expect(parsed.elapsed).toBeLessThan(50);
    // flush should bound cleanly well under a hung network
    expect(parsed.flushElapsed).toBeLessThan(2000);
  }, 15_000);

  it("generated bootstrap never awaits exportMoleSpan in withMoleTrace finally", () => {
    const src = getTsBootstrapSource();
    expect(src).toContain("flushMoleSpans");
    expect(src).toContain("MOLE_EXPORT_TIMEOUT_MS");
    expect(src).toMatch(/node:http/);
    expect(src).toMatch(/\.unref\(/);
    expect(src).toMatch(/EXPORT_TIMEOUT_MS/);
    expect(src).toMatch(/finally\s*\{[\s\S]*?exportMoleSpan\(/);
    expect(src).not.toMatch(/finally\s*\{[\s\S]*?await\s+exportMoleSpan\(/);
  });
});

describe("P0: strict-TS monorepo scan + init", () => {
  it("scans workspace package.json and ranks main.ts over barrel index.ts", () => {
    const dir = tmpDir("mole-mono-");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["apps/*", "packages/*"],
      })
    );
    fs.writeFileSync(
      path.join(dir, "pnpm-workspace.yaml"),
      "packages:\n  - apps/*\n  - packages/*\n"
    );
    fs.mkdirSync(path.join(dir, "apps/api/src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "packages/otel"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "apps/api/package.json"),
      JSON.stringify({
        name: "api",
        dependencies: { openai: "^4.0.0" },
      })
    );
    fs.writeFileSync(
      path.join(dir, "packages/otel/package.json"),
      JSON.stringify({
        name: "@acme/otel",
        dependencies: { "@opentelemetry/api": "^1.9.0" },
      })
    );
    fs.writeFileSync(
      path.join(dir, "apps/api/src/index.ts"),
      `export * from "./main.js";\n`
    );
    fs.writeFileSync(
      path.join(dir, "apps/api/src/main.ts"),
      `export async function boot() { return fetch("http://localhost:4000/chat/completions"); }\n`
    );
    fs.writeFileSync(
      path.join(dir, "apps/api/src/tasks.ts"),
      `export function runTask (name: string) { return name; }\nconst x = "Task (demo)";\n`
    );

    const profile = scanRepo(dir);
    expect(profile.sdks.some((s) => s.name === "openai")).toBe(true);
    expect(profile.sdks.some((s) => s.name === "opentelemetry")).toBe(true);
    expect(profile.callSites.some((c) => c.sdkHint === "crewai")).toBe(false);
    expect(profile.entrypoints[0]?.file).toMatch(/main\.ts$/);
    expect(
      profile.callSites.some(
        (c) =>
          c.sdkHint === "litellm" ||
          c.sdkHint === "openai-compat" ||
          c.snippet.includes("/chat/completions")
      )
    ).toBe(true);
  });

  it("places mole_tracing.ts inside src/ and compiles under strictest TS", () => {
    const dir = tmpDir("mole-strict-");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "strict-app",
        type: "module",
        main: "src/main.ts",
        dependencies: { openai: "^4.0.0" },
      })
    );
    fs.writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noPropertyAccessFromIndexSignature: true,
          exactOptionalPropertyTypes: true,
          noUnusedLocals: true,
          noUnusedParameters: true,
          noImplicitReturns: true,
          verbatimModuleSyntax: true,
          module: "NodeNext",
          moduleResolution: "NodeNext",
          target: "ES2022",
          rootDir: "src",
          types: ["node"],
          skipLibCheck: true,
        },
        include: ["src"],
      })
    );
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "src/main.ts"),
      `export async function main() { return "ok"; }\n`
    );
    fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");

    const applied = applyInstrumentation(dir, {
      mode: "selective",
      entry: "src/main.ts",
    });
    expect(fs.existsSync(path.join(dir, "src/mole_tracing.ts"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "mole_tracing.ts"))).toBe(false);
    const entry = fs.readFileSync(path.join(dir, "src/main.ts"), "utf8");
    expect(entry).toContain('from "./mole_tracing.js"');
    expect(fs.readFileSync(path.join(dir, ".gitignore"), "utf8")).toContain(
      ".mole/"
    );

    // Typecheck generated bootstrap alone under strict flags (no DOM lib).
    const checkDir = path.join(dir, "tsc-check");
    fs.mkdirSync(checkDir, { recursive: true });
    fs.writeFileSync(
      path.join(checkDir, "package.json"),
      JSON.stringify({ name: "tsc-check", type: "module" })
    );
    fs.copyFileSync(
      path.join(dir, "src/mole_tracing.ts"),
      path.join(checkDir, "mole_tracing.ts")
    );
    fs.writeFileSync(
      path.join(checkDir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noPropertyAccessFromIndexSignature: true,
          exactOptionalPropertyTypes: true,
          noUnusedLocals: true,
          noUnusedParameters: true,
          noImplicitReturns: true,
          verbatimModuleSyntax: true,
          module: "NodeNext",
          moduleResolution: "NodeNext",
          target: "ES2022",
          types: ["node"],
          typeRoots: [path.join(REPO_ROOT, "node_modules/@types")],
          lib: ["ES2022"],
          skipLibCheck: true,
          noEmit: true,
        },
        include: ["mole_tracing.ts"],
      })
    );
    const tsc = path.join(REPO_ROOT, "node_modules/typescript/bin/tsc");
    let tscOut = "";
    try {
      tscOut = execFileSync(process.execPath, [tsc, "-p", checkDir, "--noEmit"], {
        encoding: "utf8",
      });
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      tscOut = `${e.stdout ?? ""}${e.stderr ?? ""}${e.message ?? ""}`;
    }
    expect(tscOut, tscOut).not.toMatch(/error TS/);

    undoInstrumentation(dir, applied);
  });

  it("accepts --dry-run and prints concise unified diff", () => {
    const dir = tmpDir("mole-dry-");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "dry",
        main: "src/main.ts",
        dependencies: { openai: "^4" },
      })
    );
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    const body = Array.from({ length: 40 }, (_, i) => `export const n${i} = ${i};`).join(
      "\n"
    );
    fs.writeFileSync(path.join(dir, "src/main.ts"), body + "\n");

    const cli = path.join(REPO_ROOT, "src/cli/index.ts");
    const out = runWithTsx([cli, "init", dir, "--dry-run", "--entry", "src/main.ts"], {
      cwd: dir,
    });
    expect(out).toContain("Dry-run only");
    expect(out).toContain("@@");
    // Must not dump the entire bootstrap (summarized create)
    expect(out).toMatch(/more lines omitted|withMoleTrace/);
    // Prepend hunk should be small (context), not dump all 40 lines twice
    const plusLines = out.split("\n").filter((l) => l.startsWith("+")).length;
    expect(plusLines).toBeLessThan(80);
  });
});

describe("P1: PII redaction + SQLite storage", () => {
  it("detects prefixed keys and env-style secrets, stores redacted", async () => {
    expect(
      findPiiKinds("OPENAI_API_KEY=sk-test-fake1234567890abcdef")
    ).toContain("env_secret");
    expect(findPiiKinds("sk-proj-abc_123-xyz4567890")).toContain("openai_key");

    const r1 = redactSecrets("OPENAI_API_KEY=sk-test-fake1234567890abcdef");
    expect(r1.text).toMatch(/\[REDACTED:/);
    expect(r1.text).not.toContain("sk-test-fake");

    const r2 = redactSecrets("token sk-proj-abc_123-xyz4567890");
    expect(r2.text).toMatch(/\[REDACTED:openai_key\]/);

    const dbPath = path.join(os.tmpdir(), `mole-redact-${Date.now()}.db`);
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

    const span: NormalizedSpan = {
      spanId: "pii1",
      traceId: "pii_trace",
      parentSpanId: null,
      name: "llm",
      spanKind: "llm",
      serviceName: "s",
      projectName: "p",
      sessionId: null,
      environment: "dev",
      startTimeNs: 1e6,
      endTimeNs: 2e6,
      durationMs: 1,
      statusCode: "ok",
      statusMessage: null,
      model: "gpt",
      provider: "openai",
      inputTokens: 1,
      outputTokens: 1,
      totalTokens: 2,
      estimatedCostUsd: 0,
      inputPreview: "OPENAI_API_KEY=sk-test-fake1234567890abcdef",
      outputPreview: "using sk-proj-abc_123-xyz4567890 now",
      attributes: { "llm.prompt": "key=sk-proj-abc_123-xyz4567890" },
      events: [],
      resource: {},
    };

    expect(isRedactionEnabled()).toBe(true);
    const bus = new EventBus();
    const fired = await evaluateTriggersForSpans(db, [span], bus);
    expect(fired.length).toBe(1);

    const stored = redactSpanForStorage(span).span;
    db.ingestSpans([stored]);
    const detail = db.getTrace("pii_trace");
    expect(detail).toBeTruthy();
    const s = detail!.spans[0]!;
    expect(s.input_preview).toMatch(/\[REDACTED:/);
    expect(s.input_preview).not.toContain("sk-test-fake");
    expect(s.output_preview).toMatch(/\[REDACTED:/);
    expect(s.attributes_json).not.toContain("sk-proj-abc_123-xyz4567890");
    expect(s.attributes_json).toMatch(/\[REDACTED:/);
  });
});

describe("P1: lean MCP get_trace + get_errors", () => {
  it("summaryOnly/maxChars stay compact; get_errors returns real errorMessage", () => {
    const dbPath = path.join(os.tmpdir(), `mole-mcp-lean-${Date.now()}.db`);
    const db = new MoleDb(dbPath);
    cleanups.push(() => {
      db.close();
      try {
        fs.unlinkSync(dbPath);
      } catch {
        /* ignore */
      }
    });

    db.ingestSpans([
      {
        spanId: "e1",
        traceId: "err_trace",
        parentSpanId: null,
        name: "agent.run",
        spanKind: "agent",
        serviceName: "api",
        projectName: "p",
        sessionId: null,
        environment: "dev",
        startTimeNs: Date.now() * 1e6,
        endTimeNs: Date.now() * 1e6 + 1e6,
        durationMs: 12,
        statusCode: "error",
        statusMessage: null,
        model: null,
        provider: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        estimatedCostUsd: null,
        inputPreview: "huge prompt ".repeat(200),
        outputPreview: "huge completion ".repeat(200),
        attributes: { "error.message": "boom from attr" },
        events: [],
        resource: {},
      },
      {
        spanId: "ok1",
        traceId: "err_trace",
        parentSpanId: "e1",
        name: "tool.ok",
        spanKind: "tool",
        serviceName: "api",
        projectName: "p",
        sessionId: null,
        environment: "dev",
        startTimeNs: Date.now() * 1e6,
        endTimeNs: Date.now() * 1e6 + 1e6,
        durationMs: 3,
        statusCode: "ok",
        statusMessage: null,
        model: null,
        provider: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: 10,
        estimatedCostUsd: 0,
        inputPreview: "x",
        outputPreview: "y",
        attributes: {},
        events: [],
        resource: {},
      },
    ]);

    const full = callMcpTool(db, "get_trace", { traceId: "err_trace" }) as {
      spans: Array<Record<string, unknown>>;
    };
    const fullText = JSON.stringify(full);
    expect(fullText).not.toContain("No deterministic anomaly heuristics matched");

    const summary = callMcpTool(db, "get_trace", {
      traceId: "err_trace",
      summaryOnly: true,
    }) as { spans: Array<Record<string, unknown>> };
    expect(summary.spans[0]).toMatchObject({
      spanId: "e1",
      name: "agent.run",
      status: "error",
      errorMessage: "boom from attr",
    });
    expect(summary.spans[0]).not.toHaveProperty("inputPreview");
    expect(JSON.stringify(summary).length).toBeLessThan(fullText.length);

    const capped = callMcpTool(db, "get_trace", {
      traceId: "err_trace",
      maxChars: 400,
    }) as { truncated?: string };
    expect(JSON.stringify(capped).length).toBeLessThanOrEqual(500);
    expect(capped.truncated || JSON.stringify(capped).length <= 400).toBeTruthy();

    const errors = callMcpTool(db, "get_errors", {
      env: "all",
      sinceMinutes: 60,
      limit: 10,
    }) as { items: Array<{ errorMessage: string | null }> };
    expect(errors.items.length).toBeGreaterThan(0);
    expect(errors.items[0]!.errorMessage).toBe("boom from attr");
  });
});

describe("P1: undo safety + --force", () => {
  it("refuses to clobber post-init edits without --force, succeeds with --force", () => {
    const dir = tmpDir("mole-undo-safe-");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "undo-safe",
        main: "src/main.ts",
        dependencies: { openai: "^4" },
      })
    );
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    const original = `export async function main() { return "ok"; }\n`;
    fs.writeFileSync(path.join(dir, "src/main.ts"), original);

    const applied = applyInstrumentation(dir, {
      mode: "selective",
      entry: "src/main.ts",
    });
    expect(fs.existsSync(path.join(dir, ".mole-backup", "meta.json"))).toBe(
      true
    );

    // User edits after init
    fs.appendFileSync(path.join(dir, "src/main.ts"), "\n// user edit\n");

    expect(() => undoInstrumentation(dir, applied)).toThrow(UndoBlockedError);

    undoInstrumentation(dir, applied, { force: true });
    expect(fs.readFileSync(path.join(dir, "src/main.ts"), "utf8")).toBe(
      original
    );
    expect(fs.existsSync(path.join(dir, "src/mole_tracing.ts"))).toBe(false);
  });
});

describe("P0 follow-up: gitignore walk-up for monorepo init", () => {
  it("mole init apps/api updates root .gitignore with .mole/ and .mole-backup/", () => {
    const root = tmpDir("mole-gi-mono-");
    execSync("git init", { cwd: root, stdio: "pipe" });
    fs.writeFileSync(path.join(root, ".gitignore"), "node_modules/\n");
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "mono", private: true, workspaces: ["apps/*"] })
    );
    const api = path.join(root, "apps/api");
    fs.mkdirSync(path.join(api, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(api, "package.json"),
      JSON.stringify({
        name: "api",
        main: "src/main.ts",
        dependencies: { openai: "^4" },
      })
    );
    fs.writeFileSync(
      path.join(api, "src/main.ts"),
      `export async function main() { return 1; }\n`
    );
    // No .gitignore inside apps/api
    expect(fs.existsSync(path.join(api, ".gitignore"))).toBe(false);
    expect(findGitRoot(api)).toBe(root);

    applyInstrumentation(api, { mode: "selective", entry: "src/main.ts" });

    const gi = fs.readFileSync(path.join(root, ".gitignore"), "utf8");
    expect(gi).toContain(".mole/");
    expect(gi).toContain(".mole-backup/");
    expect(fs.existsSync(path.join(api, ".gitignore"))).toBe(false);

    // Idempotent
    expect(ensureMoleGitignore(api)).toBeNull();
  });
});

describe("P0 follow-up: tool_loop fires on first batch ingest", () => {
  it("fires tool_loop when 5 repeated tool spans arrive in one ingest", async () => {
    const servers: MoleServer[] = [];
    cleanups.push(async () => {
      while (servers.length) await servers.pop()!.close();
    });

    const dbPath = path.join(os.tmpdir(), `mole-tool-loop-${Date.now()}.db`);
    const server = await startMoleServer({
      host: "127.0.0.1",
      port: 0,
      dbPath,
      retentionDays: null,
      corsOrigin: null,
      apiKey: null,
      uiDir: null,
      openBrowser: false,
    });
    servers.push(server);
    cleanups.push(() => {
      try {
        fs.unlinkSync(dbPath);
      } catch {
        /* ignore */
      }
    });

    // Isolate: only tool_loop enabled
    server.db.db.exec("DELETE FROM triggers; DELETE FROM trigger_runs; DELETE FROM insights;");
    server.db.createTrigger({
      name: "Tool call loop",
      match: { rule: "tool_loop", threshold: 4 },
      actionType: "notify_ui",
      cooldownSec: 60,
    });

    const now = Date.now() * 1e6;
    const traceId = "dddddddddddddddddddddddddddddddd";
    const spans = Array.from({ length: 5 }, (_, i) => ({
      traceId,
      spanId: `eeeeeeeeeeeeeee${i}`,
      name: "tool.search_knowledge",
      kind: 1,
      startTimeUnixNano: String(now + i * 1e6),
      endTimeUnixNano: String(now + i * 1e6 + 5e6),
      attributes: [
        { key: "openinference.span.kind", value: { stringValue: "tool" } },
      ],
      status: { code: 1 },
    }));

    const res = await fetch(`${server.url}/v1/traces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "loop-test" } },
                {
                  key: "deployment.environment",
                  value: { stringValue: "dev" },
                },
              ],
            },
            scopeSpans: [{ spans }],
          },
        ],
      }),
    });
    expect(res.ok).toBe(true);

    const runs = server.db.listTriggerRuns();
    const okRuns = runs.filter((r) => r.status === "ok");
    expect(okRuns.length).toBeGreaterThanOrEqual(1);
    expect(server.db.countToolCallsInTrace(traceId, "tool.search_knowledge")).toBe(
      5
    );
  });
});
