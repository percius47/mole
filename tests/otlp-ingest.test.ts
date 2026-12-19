import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MoleDb } from "../src/server/db.js";
import { normalizeOtlpExport } from "../src/server/otlp.js";
import { encodeOtlpProtobuf } from "../src/server/otlp-protobuf.js";
import { parseOtlpBody } from "../src/server/otlp.js";
import { startMoleServer } from "../src/server/app.js";
import type { MoleServer } from "../src/server/app.js";

function tmpDb(): string {
  return path.join(os.tmpdir(), `mole-test-${Date.now()}-${Math.random()}.db`);
}

function samplePayload(env = "dev") {
  const now = Date.now() * 1e6;
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: "unit-agent" } },
            { key: "deployment.environment", value: { stringValue: env } },
            { key: "project.name", value: { stringValue: "unit" } },
          ],
        },
        scopeSpans: [
          {
            spans: [
              {
                traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                spanId: "bbbbbbbbbbbbbbbb",
                name: "agent.run",
                kind: 1,
                startTimeUnixNano: String(now),
                endTimeUnixNano: String(now + 1000e6),
                attributes: [
                  { key: "openinference.span.kind", value: { stringValue: "agent" } },
                  { key: "session.id", value: { stringValue: "sess_1" } },
                  { key: "input.value", value: { stringValue: "hello agent" } },
                ],
                status: { code: 1 },
              },
              {
                traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                spanId: "cccccccccccccccc",
                parentSpanId: "bbbbbbbbbbbbbbbb",
                name: "chat",
                kind: 1,
                startTimeUnixNano: String(now + 10e6),
                endTimeUnixNano: String(now + 800e6),
                attributes: [
                  { key: "openinference.span.kind", value: { stringValue: "llm" } },
                  { key: "gen_ai.request.model", value: { stringValue: "gpt-4o-mini" } },
                  { key: "gen_ai.system", value: { stringValue: "openai" } },
                  { key: "gen_ai.usage.input_tokens", value: { intValue: 100 } },
                  { key: "gen_ai.usage.output_tokens", value: { intValue: 50 } },
                  { key: "session.id", value: { stringValue: "sess_1" } },
                  { key: "input.value", value: { stringValue: "prompt text" } },
                  { key: "output.value", value: { stringValue: "completion text" } },
                ],
                status: { code: 1 },
              },
            ],
          },
        ],
      },
    ],
  };
}

const servers: MoleServer[] = [];
const dbs: MoleDb[] = [];

afterEach(async () => {
  while (servers.length) {
    const s = servers.pop()!;
    await s.close();
  }
  while (dbs.length) {
    const d = dbs.pop()!;
    d.close();
    try {
      fs.unlinkSync(d.path);
    } catch {
      /* ignore */
    }
  }
});

describe("OTLP ingest", () => {
  it("normalizes GenAI + OpenInference JSON attributes", () => {
    const spans = normalizeOtlpExport(samplePayload("staging"));
    expect(spans).toHaveLength(2);
    expect(spans[0]!.spanKind).toBe("agent");
    expect(spans[1]!.spanKind).toBe("llm");
    expect(spans[1]!.model).toBe("gpt-4o-mini");
    expect(spans[1]!.inputTokens).toBe(100);
    expect(spans[1]!.outputTokens).toBe(50);
    expect(spans[0]!.environment).toBe("staging");
    expect(spans[0]!.sessionId).toBe("sess_1");
    expect(spans[0]!.projectName).toBe("unit");
  });

  it("ingests JSON via HTTP and stores environment/session", async () => {
    const dbPath = tmpDb();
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

    const res = await fetch(`${server.url}/v1/traces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(samplePayload("prod")),
    });
    expect(res.status).toBe(200);

    const traces = server.db.listTraces({ environment: "prod" });
    expect(traces.items.length).toBe(1);
    expect(traces.items[0]!.environment).toBe("prod");
    expect(traces.items[0]!.session_id).toBe("sess_1");
    expect(traces.items[0]!.total_tokens).toBe(150);

    const detail = server.db.getTrace(traces.items[0]!.trace_id)!;
    expect(detail.spans).toHaveLength(2);
  });

  it("ingests application/x-protobuf", async () => {
    const dbPath = tmpDb();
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

    const payload = samplePayload("dev");
    const bytes = await encodeOtlpProtobuf(payload);
    const res = await fetch(`${server.url}/v1/traces`, {
      method: "POST",
      headers: { "content-type": "application/x-protobuf" },
      body: bytes,
    });
    expect(res.status).toBe(200);
    expect(server.db.listTraces({}).items.length).toBe(1);

    const decoded = await parseOtlpBody("application/x-protobuf", bytes);
    const spans = normalizeOtlpExport(decoded);
    expect(spans.length).toBeGreaterThanOrEqual(1);
  });
});
