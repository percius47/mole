import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { handleMcpRequest } from "../src/mcp/protocol.js";
import { callMcpTool, MCP_TOOLS } from "../src/mcp/tools.js";
import { MoleDb } from "../src/server/db.js";
import { startMoleServer } from "../src/server/app.js";
import { buildTestTracePayloads } from "../src/server/test-trace.js";
import { normalizeOtlpExport } from "../src/server/otlp.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function seedDb(): MoleDb {
  const dbPath = path.join(os.tmpdir(), `mole-mcp-${Date.now()}-${Math.random()}.db`);
  const db = new MoleDb(dbPath);
  cleanups.push(() => {
    db.close();
    try {
      fs.unlinkSync(dbPath);
    } catch {
      /* ignore */
    }
  });
  const payloads = buildTestTracePayloads({ multiEnv: true });
  const spans = payloads.flatMap((p) => normalizeOtlpExport(p));
  db.ingestSpans(spans);
  return db;
}

describe("MCP tools (direct)", () => {
  it("lists all 6 tools", () => {
    expect(MCP_TOOLS.map((t) => t.name).sort()).toEqual(
      [
        "get_analytics",
        "get_errors",
        "get_trace",
        "get_trigger_alerts",
        "list_traces",
        "setup_guide",
      ].sort()
    );
  });

  it("list_traces / get_trace / get_errors / get_trigger_alerts / get_analytics / setup_guide", () => {
    const db = seedDb();

    const listed = callMcpTool(db, "list_traces", { env: "all", limit: 10 }) as {
      items: Array<{ id: string; name: string; env: string; status: string }>;
    };
    expect(listed.items.length).toBeGreaterThan(0);
    expect(listed.items[0]).toMatchObject({
      id: expect.any(String),
      name: expect.any(String),
      env: expect.any(String),
      status: expect.any(String),
    });

    const trace = callMcpTool(db, "get_trace", { traceId: listed.items[0]!.id }) as {
      trace: { id: string };
      spans: unknown[];
    };
    expect(trace.trace.id).toBe(listed.items[0]!.id);
    expect(trace.spans.length).toBeGreaterThan(0);

    const errors = callMcpTool(db, "get_errors", { env: "all", sinceMinutes: 60 * 24, limit: 10 }) as {
      items: unknown[];
    };
    expect(Array.isArray(errors.items)).toBe(true);

    const alerts = callMcpTool(db, "get_trigger_alerts", { env: "all", limit: 5 }) as {
      triggers: unknown[];
      recentRuns: unknown[];
    };
    expect(Array.isArray(alerts.triggers)).toBe(true);

    const analytics = callMcpTool(db, "get_analytics", { env: "all", sinceHours: 24 }) as {
      totalTraces: number;
      byEnvironment: unknown[];
      byModel: unknown[];
    };
    expect(analytics.totalTraces).toBeGreaterThan(0);

    const guide = callMcpTool(db, "setup_guide", {
      language: "ts",
      mode: "selective",
      targetDescription: "planner + tools",
    }) as { selectiveSnippet: string; env: { MOLE_MODE: string } };
    expect(guide.env.MOLE_MODE).toBe("selective");
    expect(guide.selectiveSnippet).toContain("withMoleTrace");
  });
});

describe("MCP protocol handler (stdio path)", () => {
  it("handles initialize, ping, tools/list, tools/call", () => {
    const db = seedDb();

    const init = handleMcpRequest(db, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0" } },
    });
    expect(init.result).toMatchObject({
      protocolVersion: "2025-03-26",
      serverInfo: { name: "mole" },
    });

    const ping = handleMcpRequest(db, { jsonrpc: "2.0", id: 2, method: "ping" });
    expect(ping.error).toBeUndefined();

    const list = handleMcpRequest(db, { jsonrpc: "2.0", id: 3, method: "tools/list" });
    const tools = (list.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(MCP_TOOLS.map((t) => t.name)));

    for (const name of MCP_TOOLS.map((t) => t.name)) {
      const args =
        name === "get_trace"
          ? {
              traceId: (
                callMcpTool(db, "list_traces", { limit: 1 }) as { items: Array<{ id: string }> }
              ).items[0]!.id,
            }
          : name === "setup_guide"
            ? { language: "py", mode: "auto" }
            : {};
      const call = handleMcpRequest(db, {
        jsonrpc: "2.0",
        id: name,
        method: "tools/call",
        params: { name, arguments: args },
      });
      expect(call.error, name).toBeUndefined();
      const content = (call.result as { content: Array<{ text: string }> }).content;
      expect(content[0]?.text.length).toBeGreaterThan(2);
    }
  });
});

describe("MCP HTTP POST /mcp", () => {
  it("serves JSON-RPC tools over HTTP", async () => {
    const dbPath = path.join(os.tmpdir(), `mole-mcp-http-${Date.now()}.db`);
    const server = await startMoleServer({
      host: "127.0.0.1",
      port: 0,
      dbPath,
      openBrowser: false,
      apiKey: null,
      retentionDays: null,
      corsOrigin: null,
      uiDir: null,
    });
    cleanups.push(() => {
      void server.close().then(() => {
        try {
          fs.unlinkSync(dbPath);
        } catch {
          /* ignore */
        }
      });
    });

    const payloads = buildTestTracePayloads({ environment: "dev", multiEnv: false });
    await fetch(`${server.url}/v1/traces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payloads[0]),
    });

    const meta = await fetch(`${server.url}/mcp`);
    expect(meta.status).toBe(200);
    const metaBody = (await meta.json()) as { tools: string[] };
    expect(metaBody.tools).toContain("list_traces");

    const listRes = await fetch(`${server.url}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_traces", arguments: { limit: 5 } },
      }),
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      result: { structuredContent: { items: unknown[] } };
    };
    expect(listJson.result.structuredContent.items.length).toBeGreaterThan(0);

    for (const name of [
      "get_analytics",
      "get_errors",
      "get_trigger_alerts",
      "setup_guide",
    ] as const) {
      const res = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: name,
          method: "tools/call",
          params: {
            name,
            arguments: name === "setup_guide" ? { language: "ts", mode: "selective" } : {},
          },
        }),
      });
      expect(res.status, name).toBe(200);
      const body = (await res.json()) as { error?: unknown };
      expect(body.error, name).toBeUndefined();
    }

    const firstId = listJson.result.structuredContent.items[0] as { id: string };
    const getRes = await fetch(`${server.url}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 99,
        method: "tools/call",
        params: { name: "get_trace", arguments: { traceId: firstId.id } },
      }),
    });
    const getJson = (await getRes.json()) as { result: { structuredContent: { spans: unknown[] } } };
    expect(getJson.result.structuredContent.spans.length).toBeGreaterThan(0);
  });
});
