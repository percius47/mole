/**
 * First-class alert notifiers: email (Resend / SMTP), Slack, WhatsApp
 * (Meta Cloud API + webhook relay), and generic webhook.
 *
 * All outbound text is PII/secret-redacted. Network failures never throw
 * into OTLP ingest — callers get structured SendResult objects.
 */

import type {
  AlertsConfig,
  ChannelConfig,
  EmailChannelConfig,
  SlackChannelConfig,
  WhatsAppChannelConfig,
  WebhookChannelConfig,
} from "../shared/alerts-config.js";
import { redactSecrets } from "./redact.js";

export type AlertEvent =
  | "trigger"
  | "down"
  | "silence"
  | "recovery"
  | "test";

export type AlertSeverity = "info" | "warn" | "error" | "critical";

export type AlertMessage = {
  severity: AlertSeverity;
  event: AlertEvent;
  title: string;
  summary: string;
  details: string[];
  traceId?: string;
  spanId?: string;
  deepLink?: string;
  timestamp: string;
  environment?: string;
  serviceName?: string;
};

export type SendResult = {
  ok: boolean;
  channelName: string;
  channelType: ChannelConfig["type"];
  error?: string;
  status?: number;
  dryRun?: boolean;
  /** Redacted payload that would be / was sent (useful for dry-run + tests). */
  payload?: unknown;
  attempts?: number;
};

export type SendAlertOptions = {
  dryRun?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  /** Injected SMTP send for tests. */
  smtpSend?: (args: {
    config: EmailChannelConfig;
    subject: string;
    text: string;
    html: string;
  }) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
};

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_RETRIES = 2;

function sleepDefault(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Redact all string fields on an alert before any external send. */
export function redactAlertMessage(msg: AlertMessage): AlertMessage {
  return {
    ...msg,
    title: redactSecrets(msg.title).text,
    summary: redactSecrets(msg.summary).text,
    details: msg.details.map((d) => redactSecrets(d).text),
    deepLink: msg.deepLink ? redactSecrets(msg.deepLink).text : undefined,
    environment: msg.environment
      ? redactSecrets(msg.environment).text
      : undefined,
    serviceName: msg.serviceName
      ? redactSecrets(msg.serviceName).text
      : undefined,
    traceId: msg.traceId,
    spanId: msg.spanId,
    timestamp: msg.timestamp,
    severity: msg.severity,
    event: msg.event,
  };
}

export function severityBadge(severity: AlertSeverity): string {
  switch (severity) {
    case "critical":
      return "CRITICAL";
    case "error":
      return "ERROR";
    case "warn":
      return "WARN";
    default:
      return "INFO";
  }
}

export function formatPlainText(msg: AlertMessage): string {
  const lines = [
    `[${severityBadge(msg.severity)}] ${msg.title}`,
    msg.summary,
    "",
    ...msg.details.map((d) => `• ${d}`),
  ];
  if (msg.environment) lines.push(`Environment: ${msg.environment}`);
  if (msg.serviceName) lines.push(`Service: ${msg.serviceName}`);
  if (msg.traceId) lines.push(`Trace: ${msg.traceId}`);
  if (msg.deepLink) lines.push(`Open: ${msg.deepLink}`);
  lines.push(`Time: ${msg.timestamp}`);
  return lines.filter((l) => l !== undefined).join("\n");
}

export function formatEmailHtml(msg: AlertMessage): string {
  const details = msg.details
    .map((d) => `<li>${escapeHtml(d)}</li>`)
    .join("");
  return `<!doctype html>
<html><body style="font-family:system-ui,sans-serif;line-height:1.45;color:#1a1a1a">
  <p style="margin:0 0 8px"><strong>[${escapeHtml(severityBadge(msg.severity))}]</strong> ${escapeHtml(msg.title)}</p>
  <p style="margin:0 0 12px">${escapeHtml(msg.summary)}</p>
  ${details ? `<ul style="margin:0 0 12px;padding-left:20px">${details}</ul>` : ""}
  <p style="margin:0;font-size:13px;color:#555">
    ${msg.environment ? `Environment: ${escapeHtml(msg.environment)}<br/>` : ""}
    ${msg.serviceName ? `Service: ${escapeHtml(msg.serviceName)}<br/>` : ""}
    ${msg.traceId ? `Trace: ${escapeHtml(msg.traceId)}<br/>` : ""}
    ${msg.deepLink ? `<a href="${escapeHtml(msg.deepLink)}">Open in Mole</a><br/>` : ""}
    Time: ${escapeHtml(msg.timestamp)}
  </p>
</body></html>`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function formatSlackPayload(msg: AlertMessage): {
  text: string;
  blocks: unknown[];
} {
  const text = formatPlainText(msg);
  const fields: Array<{ type: string; text: string }> = [];
  if (msg.environment) {
    fields.push({ type: "mrkdwn", text: `*Environment*\n${msg.environment}` });
  }
  if (msg.serviceName) {
    fields.push({ type: "mrkdwn", text: `*Service*\n${msg.serviceName}` });
  }
  if (msg.event) {
    fields.push({ type: "mrkdwn", text: `*Event*\n${msg.event}` });
  }
  const blocks: unknown[] = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: `[${severityBadge(msg.severity)}] ${msg.title}`.slice(0, 150),
        emoji: true,
      },
    },
    {
      type: "section",
      text: { type: "mrkdwn", text: msg.summary },
    },
  ];
  if (msg.details.length) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: msg.details.map((d) => `• ${d}`).join("\n"),
      },
    });
  }
  if (fields.length) {
    blocks.push({ type: "section", fields });
  }
  if (msg.deepLink) {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: `<${msg.deepLink}|Open in Mole>` },
    });
  }
  blocks.push({
    type: "context",
    elements: [{ type: "mrkdwn", text: msg.timestamp }],
  });
  return { text, blocks };
}

export function formatWhatsAppText(msg: AlertMessage): string {
  // Keep concise — WhatsApp text messages have practical length limits.
  const lines = [
    `*[${severityBadge(msg.severity)}]* ${msg.title}`,
    msg.summary,
    ...msg.details.slice(0, 5).map((d) => `• ${d}`),
  ];
  if (msg.deepLink) lines.push(msg.deepLink);
  return lines.join("\n").slice(0, 3500);
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  opts: {
    timeoutMs: number;
    maxRetries: number;
    fetchImpl: typeof fetch;
    sleep: (ms: number) => Promise<void>;
  }
): Promise<{ res?: Response; error?: string; attempts: number }> {
  let attempts = 0;
  let lastError = "";
  const maxAttempts = opts.maxRetries + 1;
  while (attempts < maxAttempts) {
    attempts++;
    try {
      const res = await opts.fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
      if (res.status >= 500 && attempts < maxAttempts) {
        lastError = `HTTP ${res.status}`;
        await opts.sleep(100 * 2 ** (attempts - 1));
        continue;
      }
      return { res, attempts };
    } catch (err) {
      lastError = String(err);
      if (attempts < maxAttempts) {
        await opts.sleep(100 * 2 ** (attempts - 1));
        continue;
      }
      return { error: lastError, attempts };
    }
  }
  return { error: lastError || "unknown error", attempts };
}

async function sendEmailResend(
  channelName: string,
  config: EmailChannelConfig,
  msg: AlertMessage,
  opts: Required<
    Pick<SendAlertOptions, "timeoutMs" | "maxRetries" | "fetchImpl" | "sleep">
  > & { dryRun?: boolean }
): Promise<SendResult> {
  const subject = `[Mole ${severityBadge(msg.severity)}] ${msg.title}`;
  const text = formatPlainText(msg);
  const html = formatEmailHtml(msg);
  const apiBase = (config.apiBaseUrl || "https://api.resend.com").replace(
    /\/$/,
    ""
  );
  const payload = {
    from: config.from,
    to: config.to,
    subject,
    text,
    html,
  };
  if (opts.dryRun) {
    return {
      ok: true,
      channelName,
      channelType: "email",
      dryRun: true,
      payload,
      attempts: 0,
    };
  }
  if (!config.apiKey) {
    return {
      ok: false,
      channelName,
      channelType: "email",
      error: "missing Resend apiKey",
      payload,
    };
  }
  const result = await fetchWithRetry(
    `${apiBase}/emails`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    opts
  );
  if (result.error || !result.res) {
    return {
      ok: false,
      channelName,
      channelType: "email",
      error: result.error ?? "no response",
      payload,
      attempts: result.attempts,
    };
  }
  return {
    ok: result.res.ok,
    channelName,
    channelType: "email",
    status: result.res.status,
    error: result.res.ok ? undefined : `HTTP ${result.res.status}`,
    payload,
    attempts: result.attempts,
  };
}

async function sendEmailSmtp(
  channelName: string,
  config: EmailChannelConfig,
  msg: AlertMessage,
  opts: { dryRun?: boolean; smtpSend?: SendAlertOptions["smtpSend"] }
): Promise<SendResult> {
  const subject = `[Mole ${severityBadge(msg.severity)}] ${msg.title}`;
  const text = formatPlainText(msg);
  const html = formatEmailHtml(msg);
  const payload = {
    from: config.from,
    to: config.to,
    subject,
    text,
    html,
    host: config.host,
    port: config.port,
  };
  if (opts.dryRun) {
    return {
      ok: true,
      channelName,
      channelType: "email",
      dryRun: true,
      payload,
      attempts: 0,
    };
  }
  if (!config.host) {
    return {
      ok: false,
      channelName,
      channelType: "email",
      error: "missing SMTP host",
      payload,
    };
  }
  try {
    if (opts.smtpSend) {
      await opts.smtpSend({ config, subject, text, html });
    } else {
      const nodemailer = await import("nodemailer");
      const transport = nodemailer.createTransport({
        host: config.host,
        port: config.port ?? 587,
        secure: Boolean(config.secure),
        auth:
          config.user || config.pass
            ? { user: config.user ?? "", pass: config.pass ?? "" }
            : undefined,
      });
      await transport.sendMail({
        from: config.from,
        to: config.to.join(", "),
        subject,
        text,
        html,
      });
    }
    return {
      ok: true,
      channelName,
      channelType: "email",
      payload,
      attempts: 1,
    };
  } catch (err) {
    return {
      ok: false,
      channelName,
      channelType: "email",
      error: String(err),
      payload,
      attempts: 1,
    };
  }
}

async function sendSlack(
  channelName: string,
  config: SlackChannelConfig,
  msg: AlertMessage,
  opts: Required<
    Pick<SendAlertOptions, "timeoutMs" | "maxRetries" | "fetchImpl" | "sleep">
  > & { dryRun?: boolean }
): Promise<SendResult> {
  const payload = formatSlackPayload(msg);
  if (opts.dryRun) {
    return {
      ok: true,
      channelName,
      channelType: "slack",
      dryRun: true,
      payload,
      attempts: 0,
    };
  }
  if (!config.webhookUrl) {
    return {
      ok: false,
      channelName,
      channelType: "slack",
      error: "missing Slack webhookUrl",
      payload,
    };
  }
  const result = await fetchWithRetry(
    config.webhookUrl,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
    opts
  );
  if (result.error || !result.res) {
    return {
      ok: false,
      channelName,
      channelType: "slack",
      error: result.error ?? "no response",
      payload,
      attempts: result.attempts,
    };
  }
  return {
    ok: result.res.ok,
    channelName,
    channelType: "slack",
    status: result.res.status,
    error: result.res.ok ? undefined : `HTTP ${result.res.status}`,
    payload,
    attempts: result.attempts,
  };
}

async function sendWhatsApp(
  channelName: string,
  config: WhatsAppChannelConfig,
  msg: AlertMessage,
  opts: Required<
    Pick<SendAlertOptions, "timeoutMs" | "maxRetries" | "fetchImpl" | "sleep">
  > & { dryRun?: boolean }
): Promise<SendResult> {
  const text = formatWhatsAppText(msg);

  if (config.provider === "webhook_relay") {
    const payload = {
      channel: "whatsapp" as const,
      to: config.to,
      text,
      alert: msg,
    };
    if (opts.dryRun) {
      return {
        ok: true,
        channelName,
        channelType: "whatsapp",
        dryRun: true,
        payload,
        attempts: 0,
      };
    }
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (config.authHeaderName && config.authHeaderValue) {
      headers[config.authHeaderName] = config.authHeaderValue;
    }
    const result = await fetchWithRetry(
      config.webhookUrl,
      { method: "POST", headers, body: JSON.stringify(payload) },
      opts
    );
    if (result.error || !result.res) {
      return {
        ok: false,
        channelName,
        channelType: "whatsapp",
        error: result.error ?? "no response",
        payload,
        attempts: result.attempts,
      };
    }
    return {
      ok: result.res.ok,
      channelName,
      channelType: "whatsapp",
      status: result.res.status,
      error: result.res.ok ? undefined : `HTTP ${result.res.status}`,
      payload,
      attempts: result.attempts,
    };
  }

  // Official Meta WhatsApp Cloud API only — never unofficial WhatsApp Web scrapers.
  const apiBase = (
    config.apiBaseUrl || "https://graph.facebook.com/v21.0"
  ).replace(/\/$/, "");
  const url = `${apiBase}/${config.phoneNumberId}/messages`;
  const payload = {
    messaging_product: "whatsapp",
    to: config.to,
    type: "text",
    text: { body: text },
  };
  if (opts.dryRun) {
    return {
      ok: true,
      channelName,
      channelType: "whatsapp",
      dryRun: true,
      payload: { url, body: payload },
      attempts: 0,
    };
  }
  if (!config.accessToken) {
    return {
      ok: false,
      channelName,
      channelType: "whatsapp",
      error: "missing WhatsApp accessToken",
      payload,
    };
  }
  const result = await fetchWithRetry(
    url,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    opts
  );
  if (result.error || !result.res) {
    return {
      ok: false,
      channelName,
      channelType: "whatsapp",
      error: result.error ?? "no response",
      payload,
      attempts: result.attempts,
    };
  }
  return {
    ok: result.res.ok,
    channelName,
    channelType: "whatsapp",
    status: result.res.status,
    error: result.res.ok ? undefined : `HTTP ${result.res.status}`,
    payload,
    attempts: result.attempts,
  };
}

async function sendWebhook(
  channelName: string,
  config: WebhookChannelConfig,
  msg: AlertMessage,
  opts: Required<
    Pick<SendAlertOptions, "timeoutMs" | "maxRetries" | "fetchImpl" | "sleep">
  > & { dryRun?: boolean }
): Promise<SendResult> {
  const payload = { channel: "webhook", alert: msg };
  if (opts.dryRun) {
    return {
      ok: true,
      channelName,
      channelType: "webhook",
      dryRun: true,
      payload,
      attempts: 0,
    };
  }
  const result = await fetchWithRetry(
    config.url,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(config.headers ?? {}),
      },
      body: JSON.stringify(payload),
    },
    {
      ...opts,
      timeoutMs: config.timeoutMs ?? opts.timeoutMs,
    }
  );
  if (result.error || !result.res) {
    return {
      ok: false,
      channelName,
      channelType: "webhook",
      error: result.error ?? "no response",
      payload,
      attempts: result.attempts,
    };
  }
  return {
    ok: result.res.ok,
    channelName,
    channelType: "webhook",
    status: result.res.status,
    error: result.res.ok ? undefined : `HTTP ${result.res.status}`,
    payload,
    attempts: result.attempts,
  };
}

export async function sendAlert(
  channelName: string,
  channel: ChannelConfig,
  message: AlertMessage,
  opts: SendAlertOptions = {}
): Promise<SendResult> {
  const redacted = redactAlertMessage(message);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? sleepDefault;
  const common = {
    timeoutMs,
    maxRetries,
    fetchImpl,
    sleep,
    dryRun: opts.dryRun,
  };

  try {
    switch (channel.type) {
      case "email":
        if (channel.provider === "resend") {
          return await sendEmailResend(channelName, channel, redacted, common);
        }
        return await sendEmailSmtp(channelName, channel, redacted, {
          dryRun: opts.dryRun,
          smtpSend: opts.smtpSend,
        });
      case "slack":
        return await sendSlack(channelName, channel, redacted, common);
      case "whatsapp":
        return await sendWhatsApp(channelName, channel, redacted, common);
      case "webhook":
        return await sendWebhook(channelName, channel, redacted, common);
      default:
        return {
          ok: false,
          channelName,
          channelType: "webhook",
          error: "unknown channel type",
        };
    }
  } catch (err) {
    // Never throw into OTLP ingest / trigger evaluation.
    return {
      ok: false,
      channelName,
      channelType: (channel as ChannelConfig).type,
      error: String(err),
    };
  }
}

export async function dispatchAlert(
  config: AlertsConfig,
  channelNames: string[],
  message: AlertMessage,
  opts: SendAlertOptions = {}
): Promise<SendResult[]> {
  const results: SendResult[] = [];
  for (const name of channelNames) {
    const channel = config.channels[name];
    if (!channel) {
      results.push({
        ok: false,
        channelName: name,
        channelType: "webhook",
        error: `unknown channel "${name}"`,
      });
      continue;
    }
    results.push(await sendAlert(name, channel, message, opts));
  }
  return results;
}

export function buildTestAlertMessage(
  channelName: string,
  uiBaseUrl?: string
): AlertMessage {
  return {
    severity: "info",
    event: "test",
    title: `Mole test alert → ${channelName}`,
    summary: "Synthetic test alert from `mole alerts test`.",
    details: [
      "This confirms channel wiring and PII redaction.",
      "No production incident.",
    ],
    timestamp: new Date().toISOString(),
    deepLink: uiBaseUrl ? `${uiBaseUrl.replace(/\/$/, "")}/` : undefined,
  };
}

/** Resolve a named channel or inline channel config for trigger actions. */
export function resolveChannelConfig(
  alertsConfig: AlertsConfig | null | undefined,
  actionType: "email" | "slack" | "whatsapp" | "webhook",
  actionConfig: Record<string, unknown>
): { name: string; channel: ChannelConfig } | { error: string } {
  const channelName =
    typeof actionConfig.channel === "string" ? actionConfig.channel : null;

  if (channelName) {
    const ch = alertsConfig?.channels[channelName];
    if (!ch) {
      return {
        error: `unknown channel "${channelName}" — load alerts config or use inline config`,
      };
    }
    if (ch.type !== actionType) {
      return {
        error: `channel "${channelName}" is type "${ch.type}", expected "${actionType}"`,
      };
    }
    return { name: channelName, channel: ch };
  }

  // Inline config — already env-interpolated by caller.
  if (actionType === "email") {
    const provider = actionConfig.provider === "smtp" ? "smtp" : "resend";
    const to = Array.isArray(actionConfig.to)
      ? (actionConfig.to as string[])
      : typeof actionConfig.to === "string"
        ? [actionConfig.to]
        : [];
    if (!to.length || typeof actionConfig.from !== "string") {
      return { error: "email action requires from + to (or channel name)" };
    }
    return {
      name: "inline-email",
      channel: {
        type: "email",
        provider,
        apiKey: typeof actionConfig.apiKey === "string" ? actionConfig.apiKey : undefined,
        apiBaseUrl:
          typeof actionConfig.apiBaseUrl === "string"
            ? actionConfig.apiBaseUrl
            : undefined,
        host: typeof actionConfig.host === "string" ? actionConfig.host : undefined,
        port: typeof actionConfig.port === "number" ? actionConfig.port : undefined,
        secure: Boolean(actionConfig.secure),
        user: typeof actionConfig.user === "string" ? actionConfig.user : undefined,
        pass: typeof actionConfig.pass === "string" ? actionConfig.pass : undefined,
        from: actionConfig.from,
        to,
      },
    };
  }
  if (actionType === "slack") {
    if (typeof actionConfig.webhookUrl !== "string" || !actionConfig.webhookUrl) {
      return { error: "slack action requires webhookUrl (or channel name)" };
    }
    return {
      name: "inline-slack",
      channel: { type: "slack", webhookUrl: actionConfig.webhookUrl },
    };
  }
  if (actionType === "whatsapp") {
    const provider =
      actionConfig.provider === "webhook_relay" ? "webhook_relay" : "meta_cloud";
    if (typeof actionConfig.to !== "string" || !actionConfig.to) {
      return { error: "whatsapp action requires to (or channel name)" };
    }
    if (provider === "webhook_relay") {
      if (typeof actionConfig.webhookUrl !== "string") {
        return { error: "whatsapp webhook_relay requires webhookUrl" };
      }
      return {
        name: "inline-whatsapp",
        channel: {
          type: "whatsapp",
          provider: "webhook_relay",
          webhookUrl: actionConfig.webhookUrl,
          to: actionConfig.to,
          authHeaderName:
            typeof actionConfig.authHeaderName === "string"
              ? actionConfig.authHeaderName
              : undefined,
          authHeaderValue:
            typeof actionConfig.authHeaderValue === "string"
              ? actionConfig.authHeaderValue
              : undefined,
        },
      };
    }
    if (typeof actionConfig.phoneNumberId !== "string") {
      return { error: "whatsapp meta_cloud requires phoneNumberId" };
    }
    return {
      name: "inline-whatsapp",
      channel: {
        type: "whatsapp",
        provider: "meta_cloud",
        accessToken:
          typeof actionConfig.accessToken === "string"
            ? actionConfig.accessToken
            : "",
        phoneNumberId: actionConfig.phoneNumberId,
        to: actionConfig.to,
        apiBaseUrl:
          typeof actionConfig.apiBaseUrl === "string"
            ? actionConfig.apiBaseUrl
            : undefined,
      },
    };
  }
  return { error: `unsupported inline action type ${actionType}` };
}
