/**
 * Mole v1.2.0 — alerts config, notifiers, trigger channel actions, watchdog, CLI.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AlertsConfigError,
  interpolateEnv,
  loadAlertsConfig,
  parseAlertsConfig,
  writeExampleAlertsConfig,
} from "../src/shared/alerts-config.js";
import {
  buildTestAlertMessage,
  dispatchAlert,
  redactAlertMessage,
  sendAlert,
} from "../src/agent/notifiers.js";
import { redactSecrets } from "../src/agent/redact.js";
import {
  evaluateTriggersForSpans,
  setTriggerAlertsRuntime,
} from "../src/agent/triggers.js";
import { Watchdog } from "../src/agent/watchdog.js";
import { MoleDb } from "../src/server/db.js";
import { EventBus } from "../src/server/sse.js";
import { startMoleServer } from "../src/server/app.js";
import type { NormalizedSpan } from "../src/shared/types.js";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const TSX_LOADER = pathToFileURL(require.resolve("tsx/esm")).href;

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  setTriggerAlertsRuntime(null);
  while (cleanups.length) {
    await cleanups.pop()!();
  }
});

function tmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function tmpDb(): MoleDb {
  const dbPath = path.join(os.tmpdir(), `mole-alerts-${Date.now()}-${Math.random()}.db`);
  const db = new MoleDb(dbPath);
  cleanups.push(() => {
    db.close();
    try {
      fs.unlinkSync(dbPath);
    } catch {
      /* ignore */
    }
  });
  return db;
}

function sampleSpan(over: Partial<NormalizedSpan> = {}): NormalizedSpan {
  return {
    spanId: "span1",
    traceId: "trace1",
    parentSpanId: null,
    name: "chat",
    spanKind: "llm",
    serviceName: "agent-svc",
    projectName: "demo",
    sessionId: "sess1",
    environment: "prod",
    startTimeNs: Date.now() * 1e6,
    endTimeNs: Date.now() * 1e6,
    durationMs: 6000,
    statusCode: "error",
    statusMessage: "boom",
    model: "gpt-4o-mini",
    provider: "openai",
    inputTokens: 10,
    outputTokens: 20,
    totalTokens: 30,
    estimatedCostUsd: 0.001,
    inputPreview: "hello",
    outputPreview: "world",
    attributes: {},
    events: [],
    resource: {},
    ...over,
  };
}

type Captured = {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
};

async function mockHttpServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void
): Promise<{
  url: string;
  port: number;
  requests: Captured[];
  close: () => Promise<void>;
}> {
  const requests: Captured[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers as Record<string, string | string[] | undefined>,
        body,
      });
      handler(req, res, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no port");
  const close = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  cleanups.push(close);
  return {
    url: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    requests,
    close,
  };
}

describe("alerts config loader", () => {
  it("interpolates ${ENV_VAR} placeholders", () => {
    expect(
      interpolateEnv("Bearer ${TOKEN}", { TOKEN: "abc123" } as NodeJS.ProcessEnv)
    ).toBe("Bearer abc123");
    expect(interpolateEnv("${MISSING}", {})).toBe("");
  });

  it("loads from path with env interpolation and validates", () => {
    const dir = tmpDir("mole-alerts-cfg-");
    const cfgPath = path.join(dir, "mole.alerts.json");
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        uiBaseUrl: "http://127.0.0.1:9999",
        channels: {
          slack: {
            type: "slack",
            webhookUrl: "${SLACK_HOOK}",
          },
          mail: {
            type: "email",
            provider: "resend",
            apiKey: "${RESEND_KEY}",
            from: "a@example.com",
            to: ["b@example.com"],
          },
        },
        monitors: [
          {
            type: "http_health",
            id: "h1",
            name: "Health",
            url: "http://127.0.0.1:1/health",
            intervalSec: 10,
            consecutiveFailures: 2,
            cooldownSec: 60,
            channels: ["slack"],
          },
        ],
      })
    );

    const cfg = loadAlertsConfig({
      configPath: cfgPath,
      env: {
        SLACK_HOOK: "http://example.test/hook",
        RESEND_KEY: "re_test",
      } as NodeJS.ProcessEnv,
    });
    expect(cfg).not.toBeNull();
    expect(cfg!.uiBaseUrl).toBe("http://127.0.0.1:9999");
    expect(cfg!.channels.slack).toMatchObject({
      type: "slack",
      webhookUrl: "http://example.test/hook",
    });
    expect(cfg!.channels.mail).toMatchObject({
      type: "email",
      apiKey: "re_test",
    });
    expect(cfg!.monitors).toHaveLength(1);
  });

  it("returns null when optional and missing", () => {
    const dir = tmpDir("mole-alerts-none-");
    expect(loadAlertsConfig({ cwd: dir })).toBeNull();
  });

  it("throws on validation errors", () => {
    expect(() => parseAlertsConfig({ channels: { x: { type: "nope" } } })).toThrow(
      AlertsConfigError
    );
    expect(() =>
      parseAlertsConfig({
        channels: {},
        monitors: [
          {
            type: "http_health",
            id: "h",
            name: "H",
            url: "http://x",
            intervalSec: 1,
            consecutiveFailures: 1,
            cooldownSec: 1,
            channels: ["missing"],
          },
        ],
      })
    ).toThrow(/unknown channel/);
  });

  it("writeExampleAlertsConfig uses ${ENV_VAR} placeholders", () => {
    const dir = tmpDir("mole-alerts-ex-");
    const out = path.join(dir, "mole.alerts.example.json");
    writeExampleAlertsConfig(out);
    const text = fs.readFileSync(out, "utf8");
    expect(text).toContain("${RESEND_API_KEY}");
    expect(text).toContain("${SLACK_WEBHOOK_URL}");
    expect(text).toContain("${WHATSAPP_ACCESS_TOKEN}");
    expect(text).toContain("meta_cloud");
    expect(text).toContain("webhook_relay");
    // Must be parseable after stripping _comment keys via parseAlertsConfig
    const parsed = JSON.parse(text);
    expect(() =>
      parseAlertsConfig(parsed, {
        RESEND_API_KEY: "x",
        SLACK_WEBHOOK_URL: "http://localhost/hook",
        SMTP_HOST: "localhost",
        SMTP_USER: "u",
        SMTP_PASS: "p",
        WHATSAPP_ACCESS_TOKEN: "t",
        WHATSAPP_PHONE_NUMBER_ID: "1",
        WHATSAPP_TO: "15551234567",
        WHATSAPP_RELAY_URL: "http://localhost/relay",
        WHATSAPP_RELAY_TOKEN: "r",
        ALERT_WEBHOOK_URL: "http://localhost/wh",
        ALERT_WEBHOOK_TOKEN: "w",
      } as NodeJS.ProcessEnv)
    ).not.toThrow();
  });
});

describe("notifiers: mock HTTP + redaction + retries", () => {
  it("sends Resend email with redacted PII", async () => {
    const mock = await mockHttpServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "email_1" }));
    });

    const secretMsg = buildTestAlertMessage("ops-email");
    secretMsg.summary = "Contact user@secret.test and sk-abcdefghijklmnopqrstuv";
    secretMsg.details = ["Bearer tok_abcdefghijklmnopqrst"];

    const result = await sendAlert(
      "ops-email",
      {
        type: "email",
        provider: "resend",
        apiKey: "re_test_key",
        apiBaseUrl: mock.url,
        from: "alerts@example.com",
        to: ["oncall@example.com"],
      },
      secretMsg,
      { maxRetries: 0 }
    );

    expect(result.ok).toBe(true);
    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0]!.url).toBe("/emails");
    expect(mock.requests[0]!.headers.authorization).toBe("Bearer re_test_key");
    const body = JSON.parse(mock.requests[0]!.body);
    expect(body.subject).toContain("Mole");
    expect(body.text).toContain("[REDACTED:email]");
    expect(body.text).toContain("[REDACTED:openai_key]");
    expect(body.html).toContain("[REDACTED:bearer_token]");
    expect(body.text).not.toContain("user@secret.test");
  });

  it("sends Slack webhook with Block Kit", async () => {
    const mock = await mockHttpServer((_req, res) => {
      res.writeHead(200);
      res.end("ok");
    });
    const result = await sendAlert(
      "ops-slack",
      { type: "slack", webhookUrl: mock.url },
      buildTestAlertMessage("ops-slack"),
      { maxRetries: 0 }
    );
    expect(result.ok).toBe(true);
    const body = JSON.parse(mock.requests[0]!.body);
    expect(body.text).toContain("Mole test alert");
    expect(Array.isArray(body.blocks)).toBe(true);
    expect(body.blocks[0].type).toBe("header");
  });

  it("sends Meta WhatsApp Cloud API text message", async () => {
    const mock = await mockHttpServer((_req, res) => {
      res.writeHead(200);
      res.end("{}");
    });
    const result = await sendAlert(
      "wa",
      {
        type: "whatsapp",
        provider: "meta_cloud",
        accessToken: "wa_token",
        phoneNumberId: "123456",
        to: "15550001111",
        apiBaseUrl: mock.url,
      },
      buildTestAlertMessage("wa"),
      { maxRetries: 0 }
    );
    expect(result.ok).toBe(true);
    expect(mock.requests[0]!.url).toBe("/123456/messages");
    expect(mock.requests[0]!.headers.authorization).toBe("Bearer wa_token");
    const body = JSON.parse(mock.requests[0]!.body);
    expect(body.messaging_product).toBe("whatsapp");
    expect(body.type).toBe("text");
    expect(body.to).toBe("15550001111");
    expect(body.text.body).toContain("Mole test alert");
  });

  it("sends WhatsApp webhook relay payload", async () => {
    const mock = await mockHttpServer((_req, res) => {
      res.writeHead(204);
      res.end();
    });
    const result = await sendAlert(
      "wa-relay",
      {
        type: "whatsapp",
        provider: "webhook_relay",
        webhookUrl: mock.url,
        to: "15550001111",
        authHeaderName: "X-Auth",
        authHeaderValue: "secret",
      },
      buildTestAlertMessage("wa-relay"),
      { maxRetries: 0 }
    );
    expect(result.ok).toBe(true);
    expect(mock.requests[0]!.headers["x-auth"]).toBe("secret");
    const body = JSON.parse(mock.requests[0]!.body);
    expect(body.channel).toBe("whatsapp");
    expect(body.to).toBe("15550001111");
    expect(body.text).toBeTruthy();
    expect(body.alert.event).toBe("test");
  });

  it("retries on HTTP 500 then succeeds", async () => {
    let hits = 0;
    const mock = await mockHttpServer((_req, res) => {
      hits++;
      if (hits < 3) {
        res.writeHead(500);
        res.end("nope");
        return;
      }
      res.writeHead(200);
      res.end("ok");
    });
    const result = await sendAlert(
      "ops-slack",
      { type: "slack", webhookUrl: mock.url },
      buildTestAlertMessage("ops-slack"),
      { maxRetries: 2, sleep: async () => undefined }
    );
    expect(result.ok).toBe(true);
    expect(hits).toBe(3);
    expect(result.attempts).toBe(3);
  });

  it("redactAlertMessage strips secrets from all text fields", () => {
    const redacted = redactAlertMessage({
      severity: "error",
      event: "trigger",
      title: "Leak sk-abcdefghijklmnopqrstuv",
      summary: "email me@example.com",
      details: ["phone 415-555-1212"],
      timestamp: "2020-01-01T00:00:00.000Z",
    });
    expect(redacted.title).toContain("[REDACTED:openai_key]");
    expect(redacted.summary).toContain("[REDACTED:email]");
    expect(redacted.details[0]).toContain("[REDACTED:phone]");
  });

  it("redacts Indian +91 phone numbers in outbound alerts", async () => {
    const spaced = redactSecrets("Call +91 98765 43210 now");
    expect(spaced.text).toContain("[REDACTED:phone]");
    expect(spaced.text).not.toContain("98765");
    expect(spaced.kinds).toContain("phone");

    const compact = redactSecrets("WhatsApp +919876543210 please");
    expect(compact.text).toContain("[REDACTED:phone]");
    expect(compact.text).not.toContain("919876543210");
    expect(compact.kinds).toContain("phone");

    // No false positives on ISO timestamps / hex trace ids / short numbers.
    expect(redactSecrets("2020-01-01T00:00:00.000Z").kinds).not.toContain("phone");
    expect(
      redactSecrets("trace abcdef0123456789abcdef0123456789").kinds
    ).not.toContain("phone");
    expect(redactSecrets("code +91").kinds).not.toContain("phone");

    const mock = await mockHttpServer((_req, res) => {
      res.writeHead(200);
      res.end("ok");
    });
    const msg = buildTestAlertMessage("ops-slack");
    msg.summary = "On-call +91 98765 43210 / backup +919876543210";
    const result = await sendAlert(
      "ops-slack",
      { type: "slack", webhookUrl: mock.url },
      msg,
      { maxRetries: 0 }
    );
    expect(result.ok).toBe(true);
    const body = JSON.parse(mock.requests[0]!.body);
    expect(body.text).toContain("[REDACTED:phone]");
    expect(body.text).not.toContain("98765");
    expect(body.text).not.toContain("919876543210");
  });

  it("dry-run returns payload without HTTP", async () => {
    const result = await sendAlert(
      "ops-slack",
      { type: "slack", webhookUrl: "http://127.0.0.1:1/never" },
      buildTestAlertMessage("ops-slack"),
      { dryRun: true }
    );
    expect(result.ok).toBe(true);
    expect(result.dryRun).toBe(true);
    expect(result.payload).toBeTruthy();
  });
});

describe("triggers: email/slack/whatsapp actions + cooldown", () => {
  it("fires slack action with named channel and respects cooldown", async () => {
    const mock = await mockHttpServer((_req, res) => {
      res.writeHead(200);
      res.end("ok");
    });
    const db = tmpDb();
    db.db.exec("DELETE FROM triggers; DELETE FROM trigger_runs; DELETE FROM insights;");

    const alerts = parseAlertsConfig({
      uiBaseUrl: "http://127.0.0.1:4318",
      channels: {
        "ops-slack": { type: "slack", webhookUrl: mock.url },
      },
      monitors: [],
    });
    setTriggerAlertsRuntime(alerts, { maxRetries: 0 });

    db.createTrigger({
      name: "slow alert",
      match: { rule: "latency_spike", threshold: 100, span_kind: "llm" },
      actionType: "slack",
      actionConfig: { channel: "ops-slack" },
      cooldownSec: 60,
    });

    const bus = new EventBus();
    const span = sampleSpan({ durationMs: 5000, statusCode: "ok" });

    const fired1 = await evaluateTriggersForSpans(db, [span], bus);
    expect(fired1.length).toBe(1);
    expect(mock.requests.length).toBe(1);
    const body = JSON.parse(mock.requests[0]!.body);
    expect(body.text).toContain("Trigger");

    const fired2 = await evaluateTriggersForSpans(db, [span], bus);
    expect(fired2.length).toBe(0);
    expect(db.listTriggerRuns().some((r) => r.status === "skipped")).toBe(true);
    expect(mock.requests.length).toBe(1);

    const insights = db.listInsights();
    expect(insights.some((i) => i.kind.startsWith("trigger:"))).toBe(true);
  });

  it("fires email + whatsapp inline configs", async () => {
    const emailMock = await mockHttpServer((_req, res) => {
      res.writeHead(200);
      res.end("{}");
    });
    const waMock = await mockHttpServer((_req, res) => {
      res.writeHead(200);
      res.end("{}");
    });
    const db = tmpDb();
    db.db.exec("DELETE FROM triggers; DELETE FROM trigger_runs; DELETE FROM insights;");
    setTriggerAlertsRuntime(null, { maxRetries: 0 });

    db.createTrigger({
      name: "email me",
      match: { rule: "latency_spike", threshold: 100 },
      actionType: "email",
      actionConfig: {
        provider: "resend",
        apiBaseUrl: emailMock.url,
        apiKey: "re_x",
        from: "a@example.com",
        to: ["b@example.com"],
      },
      cooldownSec: 0,
    });
    db.createTrigger({
      name: "wa me",
      match: { rule: "latency_spike", threshold: 100 },
      actionType: "whatsapp",
      actionConfig: {
        provider: "meta_cloud",
        apiBaseUrl: waMock.url,
        accessToken: "tok",
        phoneNumberId: "999",
        to: "15551212",
      },
      cooldownSec: 0,
    });

    const bus = new EventBus();
    await evaluateTriggersForSpans(db, [sampleSpan({ durationMs: 9000 })], bus);
    expect(emailMock.requests.length).toBe(1);
    expect(waMock.requests.length).toBe(1);
    expect(waMock.requests[0]!.url).toBe("/999/messages");
  });
});

describe("watchdog http_health + span_silence", () => {
  it("http_health: healthy → down after consecutiveFailures → recovery", async () => {
    let healthy = true;
    const mock = await mockHttpServer((_req, res) => {
      if (healthy) {
        res.writeHead(200);
        res.end("ok");
      } else {
        res.writeHead(503);
        res.end("down");
      }
    });

    const alertMock = await mockHttpServer((_req, res) => {
      res.writeHead(200);
      res.end("ok");
    });

    const db = tmpDb();
    const bus = new EventBus();
    const events: unknown[] = [];
    bus.add({
      id: "w",
      send: (e, d) => events.push({ e, d }),
      close: () => undefined,
    });

    const cfg = parseAlertsConfig({
      channels: {
        slack: { type: "slack", webhookUrl: alertMock.url },
      },
      monitors: [
        {
          type: "http_health",
          id: "api",
          name: "API",
          url: mock.url,
          intervalSec: 3600,
          consecutiveFailures: 2,
          cooldownSec: 0,
          channels: ["slack"],
          notifyRecovery: true,
        },
      ],
    });

    const watchdog = new Watchdog({
      db,
      bus,
      config: cfg,
      sendOpts: { maxRetries: 0, sleep: async () => undefined },
    });
    // Don't start intervals — probe manually
    const monitor = cfg.monitors[0]!;
    if (monitor.type !== "http_health") throw new Error("expected http_health");

    // Seed state via first successful probe
    watchdog["httpState"].set("api", {
      consecutiveFailures: 0,
      status: "unknown",
      lastCheckAt: null,
      lastError: null,
      lastAlertAt: null,
      wasDown: false,
      failureAlertSent: false,
    });

    let st = await watchdog.probeHttp(monitor);
    expect(st.status).toBe("up");
    expect(alertMock.requests.length).toBe(0);

    healthy = false;
    st = await watchdog.probeHttp(monitor);
    expect(st.consecutiveFailures).toBe(1);
    expect(st.status).not.toBe("down");
    expect(alertMock.requests.length).toBe(0);

    st = await watchdog.probeHttp(monitor);
    expect(st.status).toBe("down");
    expect(alertMock.requests.length).toBe(1);
    const downBody = JSON.parse(alertMock.requests[0]!.body);
    expect(downBody.text).toMatch(/down/i);

    healthy = true;
    st = await watchdog.probeHttp(monitor);
    expect(st.status).toBe("up");
    expect(alertMock.requests.length).toBe(2);
    const recoveryBody = JSON.parse(alertMock.requests[1]!.body);
    expect(recoveryBody.text).toMatch(/recover/i);

    expect(db.listInsights().some((i) => i.kind === "watchdog:down")).toBe(true);
    expect(db.listInsights().some((i) => i.kind === "watchdog:recovery")).toBe(true);
    expect(events.some((e) => (e as { e: string }).e === "watchdog.alert")).toBe(true);

    watchdog.stop();
  });

  it("span_silence: silent → recovery when spans arrive", async () => {
    const alertMock = await mockHttpServer((_req, res) => {
      res.writeHead(200);
      res.end("ok");
    });
    const db = tmpDb();
    const bus = new EventBus();

    const cfg = parseAlertsConfig({
      channels: {
        slack: { type: "slack", webhookUrl: alertMock.url },
      },
      monitors: [
        {
          type: "span_silence",
          id: "silence",
          name: "Silence",
          serviceName: "agent-svc",
          environment: "prod",
          maxSilenceSec: 1,
          checkIntervalSec: 3600,
          cooldownSec: 0,
          channels: ["slack"],
          notifyRecovery: true,
        },
      ],
    });

    let now = Date.now();
    const watchdog = new Watchdog({
      db,
      bus,
      config: cfg,
      now: () => now,
      sendOpts: { maxRetries: 0, sleep: async () => undefined },
    });
    watchdog["silenceState"].set("silence", {
      status: "unknown",
      lastCheckAt: null,
      lastError: null,
      lastAlertAt: null,
      wasSilent: false,
      lastSeenNs: null,
      failureAlertSent: false,
    });

    const monitor = cfg.monitors[0]!;
    if (monitor.type !== "span_silence") throw new Error("expected span_silence");

    // No spans → silent
    let st = await watchdog.probeSilence(monitor);
    expect(st.status).toBe("silent");
    expect(alertMock.requests.length).toBe(1);

    // Ingest a fresh span
    const span = sampleSpan({
      endTimeNs: now * 1e6,
      startTimeNs: (now - 10) * 1e6,
    });
    db.ingestSpans([span]);

    st = await watchdog.probeSilence(monitor);
    expect(st.status).toBe("ok");
    expect(alertMock.requests.length).toBe(2);
    expect(JSON.parse(alertMock.requests[1]!.body).text).toMatch(/resumed|recover/i);

    watchdog.stop();
  });

  it("http_health recovery fires under cooldownSec: 300", async () => {
    let healthy = true;
    const mock = await mockHttpServer((_req, res) => {
      res.writeHead(healthy ? 200 : 503);
      res.end(healthy ? "ok" : "down");
    });
    const alertMock = await mockHttpServer((_req, res) => {
      res.writeHead(200);
      res.end("ok");
    });
    const db = tmpDb();
    const bus = new EventBus();
    const cfg = parseAlertsConfig({
      channels: {
        slack: { type: "slack", webhookUrl: alertMock.url },
      },
      monitors: [
        {
          type: "http_health",
          id: "api",
          name: "API",
          url: mock.url,
          intervalSec: 3600,
          consecutiveFailures: 1,
          cooldownSec: 300,
          channels: ["slack"],
          notifyRecovery: true,
        },
      ],
    });
    const watchdog = new Watchdog({
      db,
      bus,
      config: cfg,
      sendOpts: { maxRetries: 0, sleep: async () => undefined },
    });
    const monitor = cfg.monitors[0]!;
    if (monitor.type !== "http_health") throw new Error("expected http_health");

    healthy = false;
    await watchdog.probeHttp(monitor);
    expect(alertMock.requests.length).toBe(1);
    expect(JSON.parse(alertMock.requests[0]!.body).text).toMatch(/down/i);

    // Recover immediately — well inside the 300s failure cooldown.
    healthy = true;
    await watchdog.probeHttp(monitor);
    expect(alertMock.requests.length).toBe(2);
    expect(JSON.parse(alertMock.requests[1]!.body).text).toMatch(/recover/i);
    expect(db.listInsights().map((i) => i.kind)).toEqual(
      expect.arrayContaining(["watchdog:down", "watchdog:recovery"])
    );
    watchdog.stop();
  });

  it("span_silence recovery fires under cooldownSec: 300", async () => {
    const alertMock = await mockHttpServer((_req, res) => {
      res.writeHead(200);
      res.end("ok");
    });
    const db = tmpDb();
    const bus = new EventBus();
    const cfg = parseAlertsConfig({
      channels: {
        slack: { type: "slack", webhookUrl: alertMock.url },
      },
      monitors: [
        {
          type: "span_silence",
          id: "silence",
          name: "Silence",
          serviceName: "agent-svc",
          environment: "prod",
          maxSilenceSec: 1,
          checkIntervalSec: 3600,
          cooldownSec: 300,
          channels: ["slack"],
          notifyRecovery: true,
        },
      ],
    });
    let now = Date.now();
    const watchdog = new Watchdog({
      db,
      bus,
      config: cfg,
      now: () => now,
      sendOpts: { maxRetries: 0, sleep: async () => undefined },
    });
    const monitor = cfg.monitors[0]!;
    if (monitor.type !== "span_silence") throw new Error("expected span_silence");

    await watchdog.probeSilence(monitor);
    expect(alertMock.requests.length).toBe(1);
    expect(JSON.parse(alertMock.requests[0]!.body).text).toMatch(/silence/i);

    // Spans resume immediately — still inside the 300s failure cooldown.
    db.ingestSpans([
      sampleSpan({
        endTimeNs: now * 1e6,
        startTimeNs: (now - 10) * 1e6,
      }),
    ]);
    await watchdog.probeSilence(monitor);
    expect(alertMock.requests.length).toBe(2);
    expect(JSON.parse(alertMock.requests[1]!.body).text).toMatch(/resumed|recover/i);
    expect(db.listInsights().map((i) => i.kind)).toEqual(
      expect.arrayContaining(["watchdog:silence", "watchdog:recovery"])
    );
    watchdog.stop();
  });

  it("redacts PII in watchdog insights stored in SQLite", async () => {
    let healthy = false;
    const mock = await mockHttpServer((_req, res) => {
      res.writeHead(healthy ? 200 : 503);
      res.end(healthy ? "ok" : "down");
    });
    const alertMock = await mockHttpServer((_req, res) => {
      res.writeHead(200);
      res.end("ok");
    });
    const db = tmpDb();
    const bus = new EventBus();
    const cfg = parseAlertsConfig({
      channels: {
        slack: { type: "slack", webhookUrl: alertMock.url },
      },
      monitors: [
        {
          type: "http_health",
          id: "api",
          name: "API contact +91 98765 43210 sk-abcdefghijklmnopqrstuv",
          url: mock.url,
          intervalSec: 3600,
          consecutiveFailures: 1,
          cooldownSec: 300,
          channels: ["slack"],
          notifyRecovery: true,
        },
      ],
    });
    const watchdog = new Watchdog({
      db,
      bus,
      config: cfg,
      sendOpts: { maxRetries: 0, sleep: async () => undefined },
    });
    const monitor = cfg.monitors[0]!;
    if (monitor.type !== "http_health") throw new Error("expected http_health");

    await watchdog.probeHttp(monitor);
    const insights = db.listInsights();
    expect(insights.length).toBeGreaterThan(0);
    const blob = insights.map((i) => `${i.title}\n${i.body}`).join("\n");
    expect(blob).toContain("[REDACTED:phone]");
    expect(blob).toContain("[REDACTED:openai_key]");
    expect(blob).not.toContain("98765");
    expect(blob).not.toContain("sk-abcdefghijklmnopqrstuv");
    watchdog.stop();
  });

  it("stop() clears intervals", async () => {
    const db = tmpDb();
    const bus = new EventBus();
    const cfg = parseAlertsConfig({
      channels: {
        slack: { type: "slack", webhookUrl: "http://127.0.0.1:1/x" },
      },
      monitors: [
        {
          type: "http_health",
          id: "h",
          name: "H",
          url: "http://127.0.0.1:1/health",
          intervalSec: 1,
          consecutiveFailures: 1,
          cooldownSec: 1,
          channels: ["slack"],
        },
      ],
    });
    const watchdog = new Watchdog({
      db,
      bus,
      config: cfg,
      sendOpts: {
        maxRetries: 0,
        fetchImpl: async () => new Response("ok", { status: 200 }),
      },
    });
    watchdog.start();
    expect(watchdog["timers"].size).toBeGreaterThan(0);
    watchdog.stop();
    expect(watchdog["timers"].size).toBe(0);
  });
});

describe("API monitors + alerts/test", () => {
  it("GET /api/monitors and POST /api/alerts/test", async () => {
    const dir = tmpDir("mole-api-alerts-");
    const cfgPath = path.join(dir, "mole.alerts.json");
    const alertMock = await mockHttpServer((_req, res) => {
      res.writeHead(200);
      res.end("ok");
    });
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        channels: {
          slack: { type: "slack", webhookUrl: alertMock.url },
        },
        monitors: [
          {
            type: "http_health",
            id: "api",
            name: "API",
            url: "http://127.0.0.1:1/nope",
            intervalSec: 3600,
            consecutiveFailures: 5,
            cooldownSec: 60,
            channels: ["slack"],
          },
        ],
      })
    );

    const dbPath = path.join(dir, "traces.db");
    const server = await startMoleServer(
      {
        host: "127.0.0.1",
        port: 0,
        dbPath,
        retentionDays: null,
        corsOrigin: null,
        apiKey: null,
        uiDir: null,
        openBrowser: false,
      },
      { alerts: { configPath: cfgPath } }
    );
    cleanups.push(() => server.close());

    const monitors = await fetch(`${server.url}/api/monitors`).then((r) => r.json());
    expect(monitors.items.length).toBe(1);
    expect(monitors.items[0].id).toBe("api");
    expect(monitors.channels).toContain("slack");

    const dry = await fetch(`${server.url}/api/alerts/test`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channel: "slack", dryRun: true }),
    }).then((r) => r.json());
    expect(dry.dryRun).toBe(true);
    expect(dry.results[0].ok).toBe(true);
    expect(dry.results[0].dryRun).toBe(true);

    const live = await fetch(`${server.url}/api/alerts/test`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channel: "slack" }),
    }).then((r) => r.json());
    expect(live.results[0].ok).toBe(true);
    expect(alertMock.requests.length).toBe(1);
  });
});

describe("CLI mole alerts init / test --dry-run", () => {
  it("alerts init and alerts test --dry-run", () => {
    const dir = tmpDir("mole-cli-alerts-");
    const example = path.join(dir, "mole.alerts.example.json");
    const out = execFileSync(
      process.execPath,
      [
        "--import",
        TSX_LOADER,
        path.join(process.cwd(), "src/cli/index.ts"),
        "alerts",
        "init",
        "--out",
        example,
      ],
      {
        encoding: "utf8",
        env: { ...process.env, NODE_OPTIONS: "--disable-warning=ExperimentalWarning" },
      }
    );
    expect(out).toContain("Wrote example alerts config");
    expect(fs.existsSync(example)).toBe(true);

    // Build a minimal real config for dry-run
    const cfgPath = path.join(dir, "mole.alerts.json");
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        channels: {
          slack: { type: "slack", webhookUrl: "http://127.0.0.1:9/hook" },
        },
        monitors: [],
      })
    );

    const testOut = execFileSync(
      process.execPath,
      [
        "--import",
        TSX_LOADER,
        path.join(process.cwd(), "src/cli/index.ts"),
        "alerts",
        "test",
        "--config",
        cfgPath,
        "--dry-run",
      ],
      {
        encoding: "utf8",
        env: { ...process.env, NODE_OPTIONS: "--disable-warning=ExperimentalWarning" },
      }
    );
    expect(testOut).toMatch(/dry-run/i);
    expect(testOut).toMatch(/✓\s+slack/);
  });
});

describe("dispatchAlert unknown channel", () => {
  it("reports missing channel without throwing", async () => {
    const cfg = parseAlertsConfig({ channels: {}, monitors: [] });
    const results = await dispatchAlert(cfg, ["nope"], buildTestAlertMessage("nope"));
    expect(results[0]!.ok).toBe(false);
    expect(results[0]!.error).toMatch(/unknown channel/);
  });
});
