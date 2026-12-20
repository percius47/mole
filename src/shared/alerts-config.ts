/**
 * Alert configuration loader for Mole watchdog + native alert channels.
 * Optional — Mole still boots with zero alerts config.
 */

import fs from "node:fs";
import path from "node:path";

export const DEFAULT_UI_BASE_URL = "http://127.0.0.1:4318";
export const DEFAULT_ALERTS_CONFIG_FILENAME = "mole.alerts.json";

export type AlertSeverity = "info" | "warn" | "error" | "critical";

export type EmailChannelConfig = {
  type: "email";
  provider: "resend" | "smtp";
  /** Resend */
  apiKey?: string;
  apiBaseUrl?: string;
  /** SMTP */
  host?: string;
  port?: number;
  secure?: boolean;
  user?: string;
  pass?: string;
  from: string;
  to: string[];
};

export type SlackChannelConfig = {
  type: "slack";
  webhookUrl: string;
};

export type WhatsAppMetaCloudConfig = {
  type: "whatsapp";
  provider: "meta_cloud";
  accessToken: string;
  phoneNumberId: string;
  to: string;
  apiBaseUrl?: string;
};

export type WhatsAppWebhookRelayConfig = {
  type: "whatsapp";
  provider: "webhook_relay";
  webhookUrl: string;
  to: string;
  authHeaderName?: string;
  authHeaderValue?: string;
};

export type WhatsAppChannelConfig =
  | WhatsAppMetaCloudConfig
  | WhatsAppWebhookRelayConfig;

export type WebhookChannelConfig = {
  type: "webhook";
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
};

export type ChannelConfig =
  | EmailChannelConfig
  | SlackChannelConfig
  | WhatsAppChannelConfig
  | WebhookChannelConfig;

export type HttpHealthMonitor = {
  type: "http_health";
  id: string;
  name: string;
  url: string;
  method?: string;
  expectedStatus?: number;
  intervalSec: number;
  timeoutMs?: number;
  consecutiveFailures: number;
  cooldownSec: number;
  channels: string[];
  notifyRecovery?: boolean;
};

export type SpanSilenceMonitor = {
  type: "span_silence";
  id: string;
  name: string;
  serviceName?: string;
  environment?: string;
  maxSilenceSec: number;
  checkIntervalSec: number;
  cooldownSec: number;
  channels: string[];
  notifyRecovery?: boolean;
};

export type MonitorConfig = HttpHealthMonitor | SpanSilenceMonitor;

export type AlertsConfig = {
  uiBaseUrl: string;
  channels: Record<string, ChannelConfig>;
  monitors: MonitorConfig[];
  /** Absolute path the config was loaded from, when known. */
  sourcePath?: string;
};

export class AlertsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AlertsConfigError";
  }
}

const ENV_PLACEHOLDER = /\$\{([A-Z][A-Z0-9_]*)\}/g;

/** Interpolate `${ENV_VAR}` placeholders in a string. Missing vars become "". */
export function interpolateEnv(
  value: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  return value.replace(ENV_PLACEHOLDER, (_m, name: string) => env[name] ?? "");
}

function interpolateDeep<T>(value: T, env: NodeJS.ProcessEnv): T {
  if (typeof value === "string") {
    return interpolateEnv(value, env) as T;
  }
  if (Array.isArray(value)) {
    return value.map((v) => interpolateDeep(v, env)) as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      // Skip comment / metadata keys
      if (k.startsWith("_") || k.startsWith("//")) continue;
      out[k] = interpolateDeep(v, env);
    }
    return out as T;
  }
  return value;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function requireString(obj: Record<string, unknown>, key: string, ctx: string): string {
  const v = obj[key];
  if (typeof v !== "string" || !v.trim()) {
    throw new AlertsConfigError(`${ctx}: "${key}" must be a non-empty string`);
  }
  return v;
}

function optionalString(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];
  if (v == null) return undefined;
  if (typeof v !== "string") {
    throw new AlertsConfigError(`"${key}" must be a string when set`);
  }
  return v;
}

function requireNumber(obj: Record<string, unknown>, key: string, ctx: string): number {
  const v = obj[key];
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new AlertsConfigError(`${ctx}: "${key}" must be a finite number`);
  }
  return v;
}

function optionalNumber(obj: Record<string, unknown>, key: string): number | undefined {
  const v = obj[key];
  if (v == null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new AlertsConfigError(`"${key}" must be a finite number when set`);
  }
  return v;
}

function requireStringArray(obj: Record<string, unknown>, key: string, ctx: string): string[] {
  const v = obj[key];
  if (!Array.isArray(v) || v.length === 0 || !v.every((x) => typeof x === "string" && x.trim())) {
    throw new AlertsConfigError(`${ctx}: "${key}" must be a non-empty string array`);
  }
  return v as string[];
}

function parseEmailChannel(name: string, raw: Record<string, unknown>): EmailChannelConfig {
  const provider = raw.provider;
  if (provider !== "resend" && provider !== "smtp") {
    throw new AlertsConfigError(`channel "${name}": email.provider must be "resend" or "smtp"`);
  }
  const from = requireString(raw, "from", `channel "${name}"`);
  const to = requireStringArray(raw, "to", `channel "${name}"`);
  if (provider === "resend") {
    return {
      type: "email",
      provider: "resend",
      apiKey: optionalString(raw, "apiKey") ?? "",
      apiBaseUrl: optionalString(raw, "apiBaseUrl"),
      from,
      to,
    };
  }
  return {
    type: "email",
    provider: "smtp",
    host: optionalString(raw, "host") ?? "",
    port: optionalNumber(raw, "port") ?? 587,
    secure: Boolean(raw.secure),
    user: optionalString(raw, "user"),
    pass: optionalString(raw, "pass"),
    from,
    to,
  };
}

function parseWhatsAppChannel(name: string, raw: Record<string, unknown>): WhatsAppChannelConfig {
  const provider = raw.provider;
  if (provider !== "meta_cloud" && provider !== "webhook_relay") {
    throw new AlertsConfigError(
      `channel "${name}": whatsapp.provider must be "meta_cloud" or "webhook_relay"`
    );
  }
  const to = requireString(raw, "to", `channel "${name}"`);
  if (provider === "meta_cloud") {
    return {
      type: "whatsapp",
      provider: "meta_cloud",
      accessToken: optionalString(raw, "accessToken") ?? "",
      phoneNumberId: requireString(raw, "phoneNumberId", `channel "${name}"`),
      to,
      apiBaseUrl: optionalString(raw, "apiBaseUrl"),
    };
  }
  return {
    type: "whatsapp",
    provider: "webhook_relay",
    webhookUrl: requireString(raw, "webhookUrl", `channel "${name}"`),
    to,
    authHeaderName: optionalString(raw, "authHeaderName"),
    authHeaderValue: optionalString(raw, "authHeaderValue"),
  };
}

function parseChannel(name: string, raw: unknown): ChannelConfig {
  if (!isRecord(raw)) {
    throw new AlertsConfigError(`channel "${name}" must be an object`);
  }
  const type = raw.type;
  if (type === "email") return parseEmailChannel(name, raw);
  if (type === "slack") {
    return {
      type: "slack",
      webhookUrl: requireString(raw, "webhookUrl", `channel "${name}"`),
    };
  }
  if (type === "whatsapp") return parseWhatsAppChannel(name, raw);
  if (type === "webhook") {
    const headers = raw.headers;
    if (headers != null && !isRecord(headers)) {
      throw new AlertsConfigError(`channel "${name}": webhook.headers must be an object`);
    }
    return {
      type: "webhook",
      url: requireString(raw, "url", `channel "${name}"`),
      headers: headers
        ? Object.fromEntries(
            Object.entries(headers).map(([k, v]) => [k, String(v)])
          )
        : undefined,
      timeoutMs: optionalNumber(raw, "timeoutMs"),
    };
  }
  throw new AlertsConfigError(
    `channel "${name}": type must be "email" | "slack" | "whatsapp" | "webhook"`
  );
}

function parseMonitor(raw: unknown, index: number): MonitorConfig {
  if (!isRecord(raw)) {
    throw new AlertsConfigError(`monitors[${index}] must be an object`);
  }
  const type = raw.type;
  const id = requireString(raw, "id", `monitors[${index}]`);
  const name = requireString(raw, "name", `monitors[${index}]`);
  const channels = requireStringArray(raw, "channels", `monitors[${index}]`);
  const cooldownSec = requireNumber(raw, "cooldownSec", `monitors[${index}]`);
  const notifyRecovery = raw.notifyRecovery === undefined ? true : Boolean(raw.notifyRecovery);

  if (type === "http_health") {
    return {
      type: "http_health",
      id,
      name,
      url: requireString(raw, "url", `monitors[${index}]`),
      method: optionalString(raw, "method") ?? "GET",
      expectedStatus: optionalNumber(raw, "expectedStatus") ?? 200,
      intervalSec: requireNumber(raw, "intervalSec", `monitors[${index}]`),
      timeoutMs: optionalNumber(raw, "timeoutMs") ?? 5000,
      consecutiveFailures: requireNumber(raw, "consecutiveFailures", `monitors[${index}]`),
      cooldownSec,
      channels,
      notifyRecovery,
    };
  }
  if (type === "span_silence") {
    return {
      type: "span_silence",
      id,
      name,
      serviceName: optionalString(raw, "serviceName"),
      environment: optionalString(raw, "environment"),
      maxSilenceSec: requireNumber(raw, "maxSilenceSec", `monitors[${index}]`),
      checkIntervalSec: requireNumber(raw, "checkIntervalSec", `monitors[${index}]`),
      cooldownSec,
      channels,
      notifyRecovery,
    };
  }
  throw new AlertsConfigError(
    `monitors[${index}]: type must be "http_health" or "span_silence"`
  );
}

export function parseAlertsConfig(
  raw: unknown,
  env: NodeJS.ProcessEnv = process.env,
  sourcePath?: string
): AlertsConfig {
  if (!isRecord(raw)) {
    throw new AlertsConfigError("alerts config root must be an object");
  }
  const interpolated = interpolateDeep(raw, env);
  const channelsRaw = interpolated.channels;
  const channels: Record<string, ChannelConfig> = {};
  if (channelsRaw != null) {
    if (!isRecord(channelsRaw)) {
      throw new AlertsConfigError('"channels" must be an object');
    }
    for (const [name, cfg] of Object.entries(channelsRaw)) {
      channels[name] = parseChannel(name, cfg);
    }
  }

  const monitorsRaw = interpolated.monitors;
  const monitors: MonitorConfig[] = [];
  if (monitorsRaw != null) {
    if (!Array.isArray(monitorsRaw)) {
      throw new AlertsConfigError('"monitors" must be an array');
    }
    for (let i = 0; i < monitorsRaw.length; i++) {
      monitors.push(parseMonitor(monitorsRaw[i], i));
    }
  }

  // Validate channel references
  for (const m of monitors) {
    for (const ch of m.channels) {
      if (!channels[ch]) {
        throw new AlertsConfigError(
          `monitor "${m.id}" references unknown channel "${ch}"`
        );
      }
    }
  }

  const uiBaseUrl =
    typeof interpolated.uiBaseUrl === "string" && interpolated.uiBaseUrl.trim()
      ? interpolated.uiBaseUrl.trim().replace(/\/$/, "")
      : DEFAULT_UI_BASE_URL;

  return { uiBaseUrl, channels, monitors, sourcePath };
}

export type LoadAlertsConfigOptions = {
  /** Explicit --config path */
  configPath?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** When true, missing config is an error instead of null. */
  required?: boolean;
};

/**
 * Resolve alerts config path:
 * `--config` > `MOLE_ALERTS_CONFIG` > `./mole.alerts.json` (if present).
 * Returns null when optional and no file found.
 */
export function resolveAlertsConfigPath(
  opts: LoadAlertsConfigOptions = {}
): string | null {
  const env = opts.env ?? process.env;
  const cwd = opts.cwd ?? process.cwd();
  if (opts.configPath) return path.resolve(cwd, opts.configPath);
  if (env.MOLE_ALERTS_CONFIG) return path.resolve(cwd, env.MOLE_ALERTS_CONFIG);
  const local = path.join(cwd, DEFAULT_ALERTS_CONFIG_FILENAME);
  if (fs.existsSync(local)) return local;
  return null;
}

export function loadAlertsConfig(
  opts: LoadAlertsConfigOptions = {}
): AlertsConfig | null {
  const env = opts.env ?? process.env;
  const cwd = opts.cwd ?? process.cwd();
  const resolved = resolveAlertsConfigPath(opts);
  if (!resolved) {
    if (opts.required) {
      throw new AlertsConfigError(
        "No alerts config found. Pass --config, set MOLE_ALERTS_CONFIG, or create ./mole.alerts.json"
      );
    }
    return null;
  }
  if (!fs.existsSync(resolved)) {
    throw new AlertsConfigError(`Alerts config not found: ${resolved}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, "utf8"));
  } catch (err) {
    throw new AlertsConfigError(
      `Failed to parse alerts config ${resolved}: ${String(err)}`
    );
  }
  return parseAlertsConfig(parsed, env, resolved);
}

/** Example config written by `mole alerts init` — placeholders only, no real secrets. */
export function exampleAlertsConfigJson(): string {
  const example = {
    _comment:
      "Mole alerts config — keep secrets in env vars via ${ENV_VAR}. Copy to mole.alerts.json and fill in.",
    uiBaseUrl: "http://127.0.0.1:4318",
    channels: {
      "ops-email": {
        type: "email",
        provider: "resend",
        apiKey: "${RESEND_API_KEY}",
        apiBaseUrl: "https://api.resend.com",
        from: "alerts@example.com",
        to: ["oncall@example.com"],
      },
      "ops-smtp": {
        type: "email",
        provider: "smtp",
        host: "${SMTP_HOST}",
        port: 587,
        secure: false,
        user: "${SMTP_USER}",
        pass: "${SMTP_PASS}",
        from: "alerts@example.com",
        to: ["oncall@example.com"],
      },
      "ops-slack": {
        type: "slack",
        webhookUrl: "${SLACK_WEBHOOK_URL}",
      },
      "ops-whatsapp": {
        type: "whatsapp",
        provider: "meta_cloud",
        accessToken: "${WHATSAPP_ACCESS_TOKEN}",
        phoneNumberId: "${WHATSAPP_PHONE_NUMBER_ID}",
        to: "${WHATSAPP_TO}",
        apiBaseUrl: "https://graph.facebook.com/v21.0",
      },
      "ops-whatsapp-relay": {
        type: "whatsapp",
        provider: "webhook_relay",
        webhookUrl: "${WHATSAPP_RELAY_URL}",
        to: "${WHATSAPP_TO}",
        authHeaderName: "Authorization",
        authHeaderValue: "Bearer ${WHATSAPP_RELAY_TOKEN}",
      },
      "ops-webhook": {
        type: "webhook",
        url: "${ALERT_WEBHOOK_URL}",
        headers: {
          Authorization: "Bearer ${ALERT_WEBHOOK_TOKEN}",
        },
      },
    },
    monitors: [
      {
        type: "http_health",
        id: "api-health",
        name: "API health",
        url: "http://127.0.0.1:3000/healthz",
        method: "GET",
        expectedStatus: 200,
        intervalSec: 30,
        timeoutMs: 5000,
        consecutiveFailures: 3,
        cooldownSec: 300,
        channels: ["ops-slack", "ops-email"],
        notifyRecovery: true,
      },
      {
        type: "span_silence",
        id: "agent-silence",
        name: "Agent span silence",
        serviceName: "my-agent",
        environment: "prod",
        maxSilenceSec: 600,
        checkIntervalSec: 60,
        cooldownSec: 300,
        channels: ["ops-slack", "ops-whatsapp"],
        notifyRecovery: true,
      },
    ],
  };
  return `${JSON.stringify(example, null, 2)}\n`;
}

export function writeExampleAlertsConfig(outPath: string): string {
  const abs = path.resolve(outPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, exampleAlertsConfigJson(), "utf8");
  return abs;
}

/** Build a deep-link into the Mole UI for a trace (optional span). */
export function buildTraceDeepLink(
  uiBaseUrl: string,
  traceId?: string | null,
  spanId?: string | null
): string | undefined {
  if (!traceId) return undefined;
  const base = uiBaseUrl.replace(/\/$/, "");
  const span = spanId ? `?span=${encodeURIComponent(spanId)}` : "";
  return `${base}/traces/${encodeURIComponent(traceId)}${span}`;
}
