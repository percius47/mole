/**
 * Verification for v1.1.1 UI polish / search / undo / unref export fixes.
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyInstrumentation,
  readMoleBackup,
  undoInstrumentation,
} from "../src/agent/patcher.js";
import { getTsBootstrapSource } from "../src/agent/templates.js";
import { startMoleServer } from "../src/server/app.js";
import type { NormalizedSpan } from "../src/shared/types.js";

const require = createRequire(import.meta.url);
const TSX_LOADER = pathToFileURL(require.resolve("tsx/esm")).href;
const REPO_ROOT = process.cwd();
const CLI = path.join(REPO_ROOT, "src/cli/index.ts");

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function tmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(
    process.execPath,
    ["--import", TSX_LOADER, CLI, ...args],
    {
      cwd: opts.cwd ?? REPO_ROOT,
      encoding: "utf8",
      env: { ...process.env, ...(opts.env ?? {}) },
    }
  );
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

describe("v1.1.1: mole_tracing void unions + strict tsc", () => {
  it("bootstrap has no `| void` / `void |` unions and typechecks strictly", () => {
    const src = getTsBootstrapSource();
    expect(src).not.toMatch(/\|\s*void\b/);
    expect(src).not.toMatch(/\bvoid\s*\|/);
    expect(src).toMatch(/:\s*undefined\b/);
    expect(src).toContain("node:http");
    expect(src).toContain("socket.unref");

    const dir = tmpDir("mole-void-tsc-");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "void-tsc", type: "module" })
    );
    fs.writeFileSync(path.join(dir, "mole_tracing.ts"), src);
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
    let out = "";
    try {
      out = execFileSync(process.execPath, [tsc, "-p", dir, "--noEmit"], {
        encoding: "utf8",
      });
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      out = `${e.stdout ?? ""}${e.stderr ?? ""}${e.message ?? ""}`;
    }
    expect(out, out).not.toMatch(/error TS/);
  });
});

describe("v1.1.1: mole undo gitignore + exit code", () => {
  it("reverts exact .gitignore lines added by mole init", () => {
    const dir = tmpDir("mole-gi-undo-");
    execFileSync("git", ["init"], { cwd: dir, stdio: "pipe" });
    fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\nDist/\n");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "gi-undo",
        main: "src/main.ts",
        dependencies: { openai: "^4" },
      })
    );
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "src/main.ts"),
      `export async function main() { return 1; }\n`
    );

    const applied = applyInstrumentation(dir, {
      mode: "selective",
      entry: "src/main.ts",
    });
    const giAfter = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
    expect(giAfter).toContain(".mole/");
    expect(giAfter).toContain(".mole-backup/");

    const meta = readMoleBackup(dir);
    expect(meta?.gitignore?.addedLines).toEqual(
      expect.arrayContaining([".mole/", ".mole-backup/"])
    );
    expect(meta?.gitignore?.path).toBe(path.join(dir, ".gitignore"));

    undoInstrumentation(dir, applied);
    const giFinal = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
    expect(giFinal).toBe("node_modules/\nDist/\n");
    expect(giFinal).not.toContain(".mole/");
    expect(giFinal).not.toContain(".mole-backup/");
  });

  it("mole undo . exits 1 when refusing post-init edits without --force", () => {
    const root = tmpDir("mole-undo-exit-");
    execFileSync("git", ["init"], { cwd: root, stdio: "pipe" });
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

    applyInstrumentation(api, { mode: "selective", entry: "src/main.ts" });
    fs.appendFileSync(path.join(api, "src/main.ts"), "\n// user edit\n");

    const fromSub = runCli(["undo", "apps/api"], { cwd: root });
    expect(fromSub.status).toBe(1);
    expect(fromSub.stderr + fromSub.stdout).toMatch(/Refusing to overwrite/i);

    const fromRoot = runCli(["undo", "."], { cwd: root });
    expect(fromRoot.status).toBe(1);
    expect(fromRoot.stderr + fromRoot.stdout).toMatch(/Refusing to overwrite/i);
  });
});

describe("v1.1.1: search API across spans + payloads", () => {
  it("matches error messages, tool names, span names, and REDACTED payloads", async () => {
    const dbPath = path.join(os.tmpdir(), `mole-search-${Date.now()}.db`);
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
    cleanups.push(async () => {
      await server.close();
      try {
        fs.unlinkSync(dbPath);
      } catch {
        /* ignore */
      }
    });

    const now = Date.now() * 1e6;
    const spans: NormalizedSpan[] = [
      {
        traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        spanId: "bbbbbbbbbbbbbbbb",
        parentSpanId: null,
        name: "agent.run",
        spanKind: "agent",
        serviceName: "search-svc",
        projectName: null,
        sessionId: "sess_search",
        environment: "dev",
        startTimeNs: now,
        endTimeNs: now + 1e7,
        durationMs: 10,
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
      {
        traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        spanId: "cccccccccccccccc",
        parentSpanId: "bbbbbbbbbbbbbbbb",
        name: "tool.read_config",
        spanKind: "tool",
        serviceName: "search-svc",
        projectName: null,
        sessionId: "sess_search",
        environment: "dev",
        startTimeNs: now + 1e6,
        endTimeNs: now + 5e6,
        durationMs: 4,
        statusCode: "error",
        statusMessage: "timeout waiting for upstream",
        model: null,
        provider: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        estimatedCostUsd: null,
        inputPreview: '{"path":"/etc/app.json"}',
        outputPreview: "secret=[REDACTED:api_key]",
        attributes: {
          "tool.name": "read_config",
          "error.message": "timeout waiting for upstream",
          "output.value": "token=[REDACTED:api_key]",
        },
        events: [],
        resource: {},
      },
    ];
    server.db.ingestSpans(spans);

    const byError = server.db.listTraces({ q: "timeout", limit: 50 });
    expect(byError.items.length).toBeGreaterThanOrEqual(1);
    expect(byError.items[0]!.match_reason).toBeTruthy();

    const byTool = server.db.listTraces({ q: "read_config", limit: 50 });
    expect(byTool.items.length).toBeGreaterThanOrEqual(1);

    const byRedacted = server.db.listTraces({ q: "REDACTED", limit: 50 });
    expect(byRedacted.items.length).toBeGreaterThanOrEqual(1);

    const bySpan = server.db.listTraces({ q: "tool.read_config", limit: 50 });
    expect(bySpan.items.length).toBeGreaterThanOrEqual(1);

    const apiHit = await fetch(
      `${server.url}/api/traces?q=${encodeURIComponent("timeout")}&limit=50`
    ).then((r) => r.json());
    expect(apiHit.items.length).toBeGreaterThanOrEqual(1);
    expect(apiHit.items[0].match_reason || apiHit.items[0].match_snippet).toBeTruthy();
  });
});

describe("v1.1.1: trigger-runs API fields", () => {
  it("returns traceId, spanId, and createdAt on each run", async () => {
    const dbPath = path.join(os.tmpdir(), `mole-trun-${Date.now()}.db`);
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
    cleanups.push(async () => {
      await server.close();
      try {
        fs.unlinkSync(dbPath);
      } catch {
        /* ignore */
      }
    });

    server.db.addTriggerRun({
      triggerId: server.db.listTriggers()[0]!.id,
      traceId: "trace_alert_1",
      spanId: "span_alert_1",
      status: "ok",
      output: { message: "fired" },
    });

    const res = await fetch(`${server.url}/api/trigger-runs`).then((r) =>
      r.json()
    );
    expect(res.items.length).toBeGreaterThanOrEqual(1);
    const row = res.items[0];
    expect(row.traceId).toBe("trace_alert_1");
    expect(row.spanId).toBe("span_alert_1");
    expect(row.createdAt).toBeTruthy();
    expect(row.fired_at).toBe(row.createdAt);
  });
});

describe("v1.1.1: unref'd blackhole export does not hold process", () => {
  it("child process exits <1s after withMoleTrace against blackhole IP", () => {
    const dir = tmpDir("mole-blackhole-");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "blackhole",
        type: "module",
        main: "src/main.ts",
        dependencies: { openai: "^4.0.0" },
      })
    );
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/main.ts"), `export const x = 1;\n`);
    applyInstrumentation(dir, { mode: "selective", entry: "src/main.ts" });

    const runner = path.join(dir, "run-blackhole.mjs");
    fs.writeFileSync(
      runner,
      `
import { pathToFileURL } from "node:url";
process.env.MOLE_MODE = "selective";
process.env.MOLE_SAMPLE_RATE = "1";
process.env.MOLE_EXPORT_TIMEOUT_MS = "1500";
process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://10.255.255.1:4318";
const { withMoleTrace } = await import(pathToFileURL(${JSON.stringify(
        path.join(dir, "src/mole_tracing.ts")
      )}).href);
const t0 = Date.now();
await withMoleTrace("fast-exit", async () => "ok");
const afterTrace = Date.now() - t0;
console.log(JSON.stringify({ afterTrace, pid: process.pid }));
// Do NOT flush — detached export child must not keep this process alive.
`
    );

    const started = Date.now();
    const result = spawnSync(
      process.execPath,
      ["--import", TSX_LOADER, runner],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        env: { ...process.env },
        timeout: 5000,
      }
    );
    const wall = Date.now() - started;
    expect(result.error, String(result.error)).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(wall).toBeLessThan(1000);
    const line = (result.stdout ?? "").split("\n").filter(Boolean).at(-1)!;
    const parsed = JSON.parse(line) as { afterTrace: number };
    expect(parsed.afterTrace).toBeLessThan(100);
  }, 15_000);
});
