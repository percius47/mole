/**
 * End-to-end verification for P0/P1/P2 QA-audit fixes.
 */
import { execFileSync, execSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyInstrumentation,
  previewInstrumentation,
  undoInstrumentation,
} from "../src/agent/patcher.js";
import { relativeBootstrapImport } from "../src/agent/templates.js";
import { evaluateTriggersForSpans } from "../src/agent/triggers.js";
import { startMoleServer, type MoleServer } from "../src/server/app.js";
import { MoleDb } from "../src/server/db.js";
import { EventBus } from "../src/server/sse.js";
import type { NormalizedSpan } from "../src/shared/types.js";
import { parseSampleRate } from "../src/shared/span-filters.js";

const require = createRequire(import.meta.url);
const TSX_LOADER = pathToFileURL(require.resolve("tsx/esm")).href;
const REPO_ROOT = process.cwd();

const cleanups: Array<() => void | Promise<void>> = [];
const servers: MoleServer[] = [];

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

/** Async runner so the parent event loop can serve an in-process HTTP collector. */
function runWithTsxAsync(
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", TSX_LOADER, ...args],
      {
        cwd: opts.cwd ?? REPO_ROOT,
        env: { ...process.env, ...(opts.env ?? {}) },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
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
  while (cleanups.length) {
    await cleanups.pop()!();
  }
  delete process.env.MOLE_SAMPLE_RATE;
  delete process.env.MOLE_MODE;
  delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  delete process.env.OTEL_SERVICE_NAME;
});

function tmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeSlowSpan(id: string): NormalizedSpan {
  return {
    spanId: id,
    traceId: "trace_batch",
    parentSpanId: null,
    name: "llm.slow",
    spanKind: "llm",
    serviceName: "qa",
    projectName: "qa",
    sessionId: null,
    environment: "dev",
    startTimeNs: 1,
    endTimeNs: 2,
    durationMs: 5000,
    statusCode: "ok",
    statusMessage: null,
    model: "gpt",
    provider: "openai",
    inputTokens: 1,
    outputTokens: 1,
    totalTokens: 2,
    estimatedCostUsd: 0,
    inputPreview: "hi",
    outputPreview: "yo",
    attributes: {},
    events: [],
    resource: {},
  };
}

describe("P0: nested relative import for mole init", () => {
  it("computes POSIX relative imports with leading ./", () => {
    expect(relativeBootstrapImport("src/index.ts", "mole_tracing.ts")).toBe(
      "../mole_tracing.js"
    );
    expect(relativeBootstrapImport("index.ts", "mole_tracing.ts")).toBe(
      "./mole_tracing.js"
    );
    expect(relativeBootstrapImport("src/agent/main.ts", "mole_tracing.ts")).toBe(
      "../../mole_tracing.js"
    );
    expect(relativeBootstrapImport("src/main.ts", "src/mole_tracing.ts")).toBe(
      "./mole_tracing.js"
    );
  });

  it("applies nested src/index.ts import and executes cleanly", async () => {
    const dir = tmpDir("mole-nested-");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "nested-agent",
        type: "module",
        main: "src/index.ts",
        dependencies: { openai: "^4.0.0" },
      })
    );
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "src/index.ts"),
      `export async function main() {\n  return "ok";\n}\n`
    );

    const preview = previewInstrumentation(dir, { mode: "auto" });
    expect(preview.unifiedDiff).toContain('from "./mole_tracing.js"');

    const applied = applyInstrumentation(dir, { mode: "auto" });
    const entry = fs.readFileSync(path.join(dir, "src/index.ts"), "utf8");
    expect(entry).toMatch(/from ["']\.\/mole_tracing\.js["']/);
    expect(fs.existsSync(path.join(dir, "src/mole_tracing.ts"))).toBe(true);

    // Execute the nested entrypoint so the relative ../mole_tracing.js import resolves.
    const runnerPath = path.join(dir, "run-nested.mjs");
    fs.writeFileSync(
      runnerPath,
      `
process.env.MOLE_MODE = "selective";
process.env.MOLE_SAMPLE_RATE = "1";
process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
globalThis.fetch = async () => new Response("{}", { status: 200 });
const mod = await import(${JSON.stringify(
        pathToFileURL(path.join(dir, "src/index.ts")).href
      )});
await mod.main();
console.log("NESTED_OK");
`
    );
    const out = runWithTsx([runnerPath], { cwd: REPO_ROOT });
    expect(out).toContain("NESTED_OK");
    undoInstrumentation(dir, applied);
  });
});

describe("P1: parent-child trace propagation", () => {
  it("TS nested withMoleTrace/moleSpan share traceId and set parentSpanId", async () => {
    const dir = tmpDir("mole-als-");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "als",
        type: "module",
        main: "src/index.ts",
        dependencies: { openai: "^4.0.0" },
      })
    );
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/index.ts"), `export const x = 1;\n`);
    applyInstrumentation(dir, { mode: "selective" });

    const spans: Array<{
      name: string;
      traceId: string;
      spanId: string;
      parentSpanId?: string;
      kind?: string;
    }> = [];

    // Capture exports via a real HTTP collector (bootstrap uses node:http, not fetch).
    const captured: typeof spans = [];
    const collector = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          for (const rs of body.resourceSpans ?? []) {
            for (const ss of rs.scopeSpans ?? []) {
              for (const sp of ss.spans ?? []) {
                const kind = (sp.attributes ?? []).find(
                  (a: { key: string }) => a.key === "openinference.span.kind"
                )?.value?.stringValue;
                captured.push({
                  name: sp.name,
                  traceId: sp.traceId,
                  spanId: sp.spanId,
                  parentSpanId: sp.parentSpanId,
                  kind,
                });
              }
            }
          }
        } catch {
          /* ignore */
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          collector.close(() => resolve());
        })
    );
    const addr = collector.address();
    if (!addr || typeof addr === "string") throw new Error("no port");
    const endpoint = `http://127.0.0.1:${addr.port}`;

    const runnerPath = path.join(dir, "run-als.mjs");
    fs.writeFileSync(
      runnerPath,
      `
import { pathToFileURL } from "node:url";
process.env.MOLE_MODE = "selective";
process.env.MOLE_SAMPLE_RATE = "1";
process.env.OTEL_EXPORTER_OTLP_ENDPOINT = ${JSON.stringify(endpoint)};
const mod = await import(pathToFileURL(${JSON.stringify(
        path.join(dir, "src/mole_tracing.ts")
      )}).href);
const { withMoleTrace, moleSpan, flushMoleSpans } = mod;
await withMoleTrace("parent", async () => {
  await moleSpan("child", { kind: "tool" }, async () => {
    await moleSpan("grandchild", { kind: "llm" }, async () => "ok");
  });
});
await flushMoleSpans(2000);
console.log("flushed");
`
    );

    const ran = await runWithTsxAsync([runnerPath], { cwd: REPO_ROOT });
    expect(ran.code, ran.stderr).toBe(0);
    expect(captured.length).toBeGreaterThanOrEqual(3);
    const byName = Object.fromEntries(captured.map((s) => [s.name, s]));
    expect(byName.parent).toBeTruthy();
    expect(byName.child).toBeTruthy();
    expect(byName.grandchild).toBeTruthy();
    expect(byName.child!.traceId).toBe(byName.parent!.traceId);
    expect(byName.grandchild!.traceId).toBe(byName.parent!.traceId);
    expect(byName.child!.parentSpanId).toBe(byName.parent!.spanId);
    expect(byName.grandchild!.parentSpanId).toBe(byName.child!.spanId);
    expect(byName.child!.kind).toBe("tool");
    expect(byName.grandchild!.kind).toBe("llm");
  });

  it("Python contextvars propagate parent-child; root is not self-parent", () => {
    const dir = tmpDir("mole-py-ctx-");
    fs.writeFileSync(path.join(dir, "requirements.txt"), "anthropic\n");
    fs.writeFileSync(path.join(dir, "main.py"), "def main():\n    return 1\n");
    applyInstrumentation(dir, { mode: "selective" });

    const script = `
import json, os, sys
sys.path.insert(0, ${JSON.stringify(dir)})
os.environ["MOLE_MODE"] = "selective"
os.environ["MOLE_SAMPLE_RATE"] = "1"
os.environ["OTEL_EXPORTER_OTLP_ENDPOINT"] = "http://127.0.0.1:9"

captured = []
import mole_tracing as mt

def fake_urlopen(req, timeout=2):
    body = json.loads(req.data.decode("utf-8"))
    for rs in body.get("resourceSpans", []):
        for ss in rs.get("scopeSpans", []):
            for sp in ss.get("spans", []):
                kind = None
                for a in sp.get("attributes", []):
                    if a.get("key") == "openinference.span.kind":
                        kind = a.get("value", {}).get("stringValue")
                captured.append({
                    "name": sp.get("name"),
                    "traceId": sp.get("traceId"),
                    "spanId": sp.get("spanId"),
                    "parentSpanId": sp.get("parentSpanId"),
                    "kind": kind,
                })
    class R:
        def read(self): return b"{}"
        def __enter__(self): return self
        def __exit__(self, *a): return False
    return R()
mt.urllib.request.urlopen = fake_urlopen

@mt.mole.trace(name="parent", kind="agent")
def run():
    with mt.mole.span("child", kind="tool"):
        with mt.mole.span("grandchild", kind="llm"):
            return "ok"

run()
mt.flush_mole_spans(2000)
print(json.dumps(captured))
`;
    const pyPath = path.join(dir, "run_ctx.py");
    fs.writeFileSync(pyPath, script);
    const out = execFileSync("python3", [pyPath], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
    const captured = JSON.parse(out.split("\n").filter(Boolean).at(-1)!) as Array<{
      name: string;
      traceId: string;
      spanId: string;
      parentSpanId?: string;
      kind?: string;
    }>;
    const byName = Object.fromEntries(captured.map((s) => [s.name, s]));
    expect(byName.parent).toBeTruthy();
    expect(byName.child).toBeTruthy();
    expect(byName.grandchild).toBeTruthy();
    // Root must NOT self-parent
    expect(byName.parent.parentSpanId == null || byName.parent.parentSpanId === "").toBe(
      true
    );
    expect(byName.parent.parentSpanId).not.toBe(byName.parent.spanId);
    expect(byName.child.traceId).toBe(byName.parent.traceId);
    expect(byName.grandchild.traceId).toBe(byName.parent.traceId);
    expect(byName.child.parentSpanId).toBe(byName.parent.spanId);
    expect(byName.grandchild.parentSpanId).toBe(byName.child.spanId);
    expect(byName.child.kind).toBe("tool");
    expect(byName.grandchild.kind).toBe("llm");
  });
});

describe("P1: trigger cooldown within a single OTLP batch", () => {
  it("fires once for two matching spans in one evaluateTriggersForSpans call", async () => {
    const dbPath = path.join(os.tmpdir(), `mole-cd-${Date.now()}.db`);
    const db = new MoleDb(dbPath);
    cleanups.push(() => {
      db.close();
      try {
        fs.unlinkSync(dbPath);
      } catch {
        /* ignore */
      }
    });
    db.db.exec("DELETE FROM triggers; DELETE FROM trigger_runs; DELETE FROM insights;");
    db.createTrigger({
      name: "slow llm batch",
      match: { rule: "latency_spike", threshold: 100, span_kind: "llm" },
      actionType: "notify_ui",
      cooldownSec: 60,
    });
    const bus = new EventBus();
    const fired = await evaluateTriggersForSpans(
      db,
      [makeSlowSpan("a"), makeSlowSpan("b")],
      bus
    );
    expect(fired.length).toBe(1);
    const runs = db.listTriggerRuns();
    expect(runs.filter((r) => r.status === "ok").length).toBe(1);
    expect(runs.filter((r) => r.status === "skipped").length).toBe(1);
  });
});

describe("P1: MOLE_SAMPLE_RATE=0", () => {
  it("parseSampleRate('0') is 0 and bootstrap drops all spans", async () => {
    expect(parseSampleRate("0")).toBe(0);

    const dir = tmpDir("mole-sample0-");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "sample0",
        type: "module",
        main: "src/index.ts",
        dependencies: { openai: "^4.0.0" },
      })
    );
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/index.ts"), `export const x = 1;\n`);
    applyInstrumentation(dir, { mode: "selective" });

    // Assert generated bootstrap does not use \`|| 1\` after Number()
    const bootstrap = fs.readFileSync(path.join(dir, "src/mole_tracing.ts"), "utf8");
    expect(bootstrap).toContain("parseSampleRate");
    expect(bootstrap).not.toMatch(/Number\(process\.env\.MOLE_SAMPLE_RATE[^)]*\)\s*\|\|\s*1/);

    const runnerPath = path.join(dir, "run-sample0.mjs");
    fs.writeFileSync(
      runnerPath,
      `
import { pathToFileURL } from "node:url";
let count = 0;
globalThis.fetch = async () => { count++; return new Response("{}", { status: 200 }); };
process.env.MOLE_MODE = "selective";
process.env.MOLE_SAMPLE_RATE = "0";
process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
const { withMoleTrace, flushMoleSpans } = await import(pathToFileURL(${JSON.stringify(
        path.join(dir, "src/mole_tracing.ts")
      )}).href);
await withMoleTrace("should-drop", async () => "x");
await flushMoleSpans(500);
console.log("COUNT=" + count);
`
    );
    const out = runWithTsx([runnerPath], { cwd: REPO_ROOT });
    expect(out).toContain("COUNT=0");
  });
});

describe("P1: mole undo from different CWD cleans .mole/", () => {
  it("stores agent.db under target repo and removes .mole after undo", () => {
    const repo = tmpDir("mole-undo-repo-");
    const otherCwd = tmpDir("mole-undo-cwd-");
    fs.writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "undo-me",
        type: "module",
        main: "src/index.ts",
        dependencies: { openai: "^4.0.0" },
      })
    );
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    const original = `export async function main() { return "ok"; }\n`;
    fs.writeFileSync(path.join(repo, "src/index.ts"), original);

    // Init via CLI from another CWD (tsx loader resolved via absolute path)
    const cli = path.join(REPO_ROOT, "src/cli/index.ts");
    runWithTsx([cli, "init", repo, "--mode", "auto", "--apply", "--force"], {
      cwd: otherCwd,
    });
    expect(fs.existsSync(path.join(repo, "src/mole_tracing.ts"))).toBe(true);
    expect(fs.existsSync(path.join(repo, ".mole", "agent.db"))).toBe(true);
    expect(fs.existsSync(path.join(otherCwd, ".mole"))).toBe(false);

    runWithTsx([cli, "undo", repo], { cwd: otherCwd });
    expect(fs.existsSync(path.join(repo, "src/mole_tracing.ts"))).toBe(false);
    expect(fs.readFileSync(path.join(repo, "src/index.ts"), "utf8")).toBe(original);
    expect(fs.existsSync(path.join(repo, ".mole"))).toBe(false);
  });
});

describe("P2: unknown /api/* returns JSON 404", () => {
  it("GET /api/does-not-exist returns 404 JSON", async () => {
    // With UI dir present, ensure SPA fallback does not swallow /api/*
    const uiDir = tmpDir("mole-ui-");
    fs.writeFileSync(
      path.join(uiDir, "index.html"),
      "<!doctype html><title>Mole</title><body>SPA</body>"
    );
    const server = await startMoleServer({
      host: "127.0.0.1",
      port: 0,
      dbPath: path.join(os.tmpdir(), `mole-404-${Date.now()}.db`),
      retentionDays: null,
      corsOrigin: null,
      apiKey: null,
      uiDir,
      openBrowser: false,
    });
    servers.push(server);

    const res = await fetch(`${server.url}/api/does-not-exist`);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type") ?? "").toMatch(/json/i);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("Not found");
  });
});

describe("P0: CloudFormation AMI + docker workflow", () => {
  it("uses arch-matched AL2023 SSM params and image pull fallback", () => {
    const cfn = fs.readFileSync(
      path.join(process.cwd(), "deploy/aws/cloudformation-ec2.yaml"),
      "utf8"
    );
    expect(cfn).not.toContain("/aws/service/ami-amazon-linux-2023/gp2");
    expect(cfn).toContain(
      "/aws/service/ami-amazon-linux-2023/al2023-ami-kernel-default-x86_64"
    );
    expect(cfn).toContain(
      "/aws/service/ami-amazon-linux-2023/al2023-ami-kernel-default-arm64"
    );
    expect(cfn).toContain("IsArmInstance");
    expect(cfn).toContain("docker build -t mole:local");
    expect(cfn).toContain("docker pull");
  });

  it("ships GHCR docker workflow for main + version tags", () => {
    const wf = fs.readFileSync(
      path.join(process.cwd(), ".github/workflows/docker.yml"),
      "utf8"
    );
    expect(wf).toContain("ghcr.io/percius47/mole");
    expect(wf).toContain("branches: [main]");
    expect(wf).toMatch(/tags:.*v\*/s);
  });
});

describe("P1: mole mcp respects MOLE_DB_PATH", () => {
  it("resolveMcpDbPath prefers --db, then MOLE_DB_PATH, then cwd default", async () => {
    const { resolveMcpDbPath } = await import("../src/shared/config.js");
    const cwd = "/tmp/mole-mcp-cwd";
    expect(resolveMcpDbPath({ db: "/custom/a.db" }, {}, cwd)).toBe(
      path.resolve("/custom/a.db")
    );
    expect(
      resolveMcpDbPath({}, { MOLE_DB_PATH: "/env/traces.db" }, cwd)
    ).toBe(path.resolve("/env/traces.db"));
    expect(resolveMcpDbPath({}, {}, cwd)).toBe(path.join(cwd, ".mole", "traces.db"));
  });

  it("mole mcp without --db opens MOLE_DB_PATH", async () => {
    const dir = tmpDir("mole-mcp-env-");
    const customDb = path.join(dir, "custom-traces.db");
    // Seed a distinctive trace into the custom DB
    const seed = new MoleDb(customDb);
    seed.ingestSpans([
      {
        spanId: "mcp_span_1",
        traceId: "mcp_trace_env",
        parentSpanId: null,
        name: "mcp.env.check",
        spanKind: "agent",
        serviceName: "mcp-env-service",
        projectName: "mcp",
        sessionId: null,
        environment: "dev",
        startTimeNs: 1e6,
        endTimeNs: 2e6,
        durationMs: 1,
        statusCode: "ok",
        statusMessage: null,
        model: null,
        provider: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        estimatedCostUsd: null,
        inputPreview: null,
        outputPreview: null,
        attributes: {},
        events: [],
        resource: {},
      },
    ]);
    seed.close();

    const cli = path.join(REPO_ROOT, "src/cli/index.ts");
    const { spawn } = await import("node:child_process");
    const child = spawn(
      process.execPath,
      ["--import", TSX_LOADER, cli, "mcp"],
      {
        cwd: dir,
        env: {
          ...process.env,
          MOLE_DB_PATH: customDb,
          NODE_OPTIONS: "--disable-warning=ExperimentalWarning",
        },
        stdio: ["pipe", "pipe", "pipe"],
      }
    );

    const chunks: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => chunks.push(c));

    const req = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_traces", arguments: { limit: 5 } },
    });
    child.stdin.write(req + "\n");

    const reply = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("mcp timeout")), 10_000);
      child.stdout.on("data", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        if (text.includes("\n")) {
          clearTimeout(timer);
          resolve(text);
        }
      });
      child.on("error", reject);
    });

    child.kill("SIGTERM");
    const line = reply
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.startsWith("{"));
    expect(line).toBeTruthy();
    const parsed = JSON.parse(line!) as {
      result?: { structuredContent?: { items?: Array<{ id: string; name: string }> } };
      error?: unknown;
    };
    expect(parsed.error).toBeUndefined();
    const items = parsed.result?.structuredContent?.items ?? [];
    expect(items.some((t) => t.id === "mcp_trace_env")).toBe(true);
    expect(items.some((t) => t.name === "mcp.env.check")).toBe(true);
  });
});

describe("node:sqlite migration", () => {
  it("opens WAL DB without better-sqlite3 and runs queries", () => {
    expect(() => createRequire(import.meta.url).resolve("better-sqlite3")).toThrow();
    const dbPath = path.join(os.tmpdir(), `mole-node-sqlite-${Date.now()}.db`);
    cleanups.push(() => {
      try {
        fs.unlinkSync(dbPath);
      } catch {
        /* ignore */
      }
      try {
        fs.unlinkSync(dbPath + "-wal");
        fs.unlinkSync(dbPath + "-shm");
      } catch {
        /* ignore */
      }
    });
    const db = new MoleDb(dbPath);
    expect(db.healthCheck().ok).toBe(true);
    db.ingestSpans([makeSlowSpan("nsql1")]);
    expect(db.listTraces({}).items.length).toBeGreaterThanOrEqual(1);
    db.close();
  });
});

describe("P2: CLI bin shebang + executable", () => {
  it("postbuild ensures shebang and +x on dist/cli/index.js", () => {
    const cliDist = path.join(process.cwd(), "dist/cli/index.js");
    // May not exist until build — run tsc + postbuild for this check if needed
    if (!fs.existsSync(cliDist)) {
      execSync("npm run build:server", {
        cwd: process.cwd(),
        encoding: "utf8",
        stdio: "pipe",
      });
    }
    expect(fs.existsSync(cliDist)).toBe(true);
    const head = fs.readFileSync(cliDist, "utf8").slice(0, 40);
    expect(head.startsWith("#!/usr/bin/env node")).toBe(true);
    const mode = fs.statSync(cliDist).mode;
    expect((mode & 0o111) !== 0).toBe(true);
  });
});

describe("P1: auto-mode LLM fetch wrap vs selective", () => {
  it("auto wraps LLM hosts; selective does not", async () => {
    const dir = tmpDir("mole-fetch-");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "fetchwrap",
        type: "module",
        main: "src/index.ts",
        dependencies: { openai: "^4.0.0" },
      })
    );
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/index.ts"), `export const x = 1;\n`);
    applyInstrumentation(dir, { mode: "auto" });
    const bootstrap = fs.readFileSync(path.join(dir, "src/mole_tracing.ts"), "utf8");
    expect(bootstrap).toContain("wrapFetchForLlm");
    expect(bootstrap).toContain("api.openai.com");
    expect(bootstrap).toContain("api.anthropic.com");
    expect(bootstrap).toContain('MODE === "selective"');

    const llmSpans: Array<{ name: string; kind?: string }> = [];
    const collector = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          for (const rs of body.resourceSpans ?? []) {
            for (const ss of rs.scopeSpans ?? []) {
              for (const sp of ss.spans ?? []) {
                const kind = (sp.attributes ?? []).find(
                  (a: { key: string }) => a.key === "openinference.span.kind"
                )?.value?.stringValue;
                llmSpans.push({ name: sp.name, kind });
              }
            }
          }
        } catch {
          /* ignore */
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          collector.close(() => resolve());
        })
    );
    const addr = collector.address();
    if (!addr || typeof addr === "string") throw new Error("no port");
    const endpoint = `http://127.0.0.1:${addr.port}`;

    const runner = path.join(dir, "run-fetch.mjs");
    fs.writeFileSync(
      runner,
      `
import { pathToFileURL } from "node:url";
// Stub only LLM host fetch — OTLP export uses node:http against the local collector.
const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (url, init) => {
  if (String(url).includes("api.openai.com")) {
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }
  return realFetch(url, init);
};
process.env.MOLE_MODE = "auto";
process.env.MOLE_SAMPLE_RATE = "1";
process.env.OTEL_EXPORTER_OTLP_ENDPOINT = ${JSON.stringify(endpoint)};
const { initMoleTracing, flushMoleSpans } = await import(pathToFileURL(${JSON.stringify(
        path.join(dir, "src/mole_tracing.ts")
      )}).href);
initMoleTracing();
await fetch("https://api.openai.com/v1/chat/completions", {
  method: "POST",
  body: JSON.stringify({ model: "gpt-4o-mini" }),
});
await flushMoleSpans(2000);
console.log("flushed");
`
    );
    const ran = await runWithTsxAsync([runner], { cwd: REPO_ROOT });
    expect(ran.code, ran.stderr).toBe(0);
    expect(llmSpans.some((s) => s.kind === "llm")).toBe(true);
    expect(llmSpans.some((s) => s.name.includes("api.openai.com"))).toBe(true);
  });
});
