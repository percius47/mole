<p align="center">
  <img src="https://mole.prushtech.com/favicon.svg" alt="Mole logo: a mole wearing a yellow miner's hard hat with a headlamp" width="88" height="88" />
</p>

<h1 align="center">Mole</h1>

<p align="center"><strong>Plant a mole inside your agents.</strong></p>

<p align="center">
  <a href="https://mole.prushtech.com">mole.prushtech.com</a> ·
  <a href="https://www.npmjs.com/package/@prushtech/mole"><img alt="npm version" src="https://img.shields.io/npm/v/@prushtech/mole.svg" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue.svg" /></a>
</p>

Mole is an MIT-licensed local observability tool for AI agents. It runs an OTLP HTTP collector on port 4318, stores traces in local SQLite, redacts secrets and PII before storage, lets Cursor and Claude Code inspect traces over MCP (`mole mcp`), and sends DOWN and RECOVERED alerts through `mole watch` to Email, Slack, and WhatsApp.

## Quickstart

```bash
# 1. Start the collector, API, and dashboard on http://127.0.0.1:4318
npx @prushtech/mole

# 2. Find LLM SDKs and the entrypoint in your repo
npx @prushtech/mole scan .

# 3. Preview the instrumentation diff, then apply it
npx @prushtech/mole init . --dry-run
npx @prushtech/mole init . --apply

# 4. Send a synthetic agent trace to verify
npx @prushtech/mole test

# 5. Revert the init patch and .gitignore if needed
npx @prushtech/mole undo .
```

Any OpenTelemetry exporter can send traces to Mole:

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
```

### MCP for Cursor and Claude Code

```json
{
  "mcpServers": {
    "mole": {
      "command": "npx",
      "args": ["-y", "@prushtech/mole", "mcp"]
    }
  }
}
```

Then ask your coding agent, for example: *"Use Mole to list recent errors and show the trace where search_knowledge was called in a loop."*

### Alerts with mole watch

```bash
npx @prushtech/mole alerts init          # writes mole.alerts.example.json with ${ENV_VAR} placeholders
cp mole.alerts.example.json mole.alerts.json
npx @prushtech/mole alerts test --dry-run
npx @prushtech/mole watch
```

Channels: Email (Resend or SMTP), Slack (Incoming Webhook), and WhatsApp (Meta WhatsApp Cloud API or a webhook relay). Secrets and PII are redacted in alerts.

## Features

- **OTLP on port 4318.** `POST /v1/traces` accepts OTLP HTTP/JSON and Protobuf.
- **Local SQLite storage.** One process, no Docker or Postgres required.
- **Pre-storage PII and secret redaction.** Detected secrets are replaced with markers such as `[REDACTED:openai_key]` before they are written.
- **Reviewable setup.** `mole init` prints a unified diff before writing; `mole undo` reverts it.
- **Deterministic triggers.** Errors, latency, token budget, secret patterns, and tool loops, with no LLM in the hot path.
- **MCP server.** `mole mcp` exposes `list_traces`, `get_trace` (with `summaryOnly` and `maxChars`), `get_errors`, `get_trigger_alerts`, `get_analytics`, and `setup_guide`.
- **Watchdog alerts.** `mole watch` monitors HTTP health and span silence and sends DOWN and RECOVERED alerts.

## Commands

| Command | Description |
|---|---|
| `mole start [--host] [--port] [--db] [--no-open]` | Start the OTLP collector, API, and dashboard |
| `mole scan [path]` | Scan a repo for LLM/agent SDKs and call sites |
| `mole init [path] [--dry-run] [--apply] [--mode auto\|selective]` | Preview or apply the tracing bootstrap |
| `mole undo [path] [--force]` | Revert the last `mole init` patch |
| `mole test` | Emit a synthetic multi-span agent trace |
| `mole mcp [--db]` | Start the MCP server over stdio |
| `mole watch [--config] [--port]` | Start the collector with the health/silence watchdog |
| `mole alerts init \| test` | Write an example alerts config, or send/dry-run test alerts |
| `mole trigger list \| add \| run` | Manage deterministic triggers |

## Architecture

```text
Your app / agent ──OTLP HTTP──▶ 127.0.0.1:4318 ──redact──▶ SQLite (.mole/traces.db)
                                      │
                      ┌───────────────┼──────────────────┐
                      ▼               ▼                  ▼
                Web dashboard     mole mcp           mole watch
                (waterfall,       (Cursor,           (DOWN / RECOVERED →
                 inspector)        Claude Code)       Email, Slack, WhatsApp)
```

```text
mole/
├── src/cli/        # mole CLI
├── src/server/     # OTLP ingest, REST API, SSE, SQLite
├── src/mcp/        # stdio MCP server
├── src/agent/      # scanner, patcher, redaction, triggers, watchdog
├── apps/web/       # React dashboard
├── apps/landing/   # mole.prushtech.com
└── tests/
```

## Configuration

| Variable | Default | Notes |
|---|---|---|
| `MOLE_HOST` | `127.0.0.1` | Bind address |
| `MOLE_PORT` | `4318` | OTLP HTTP port |
| `MOLE_DB_PATH` | `.mole/traces.db` | SQLite database path |
| `MOLE_API_KEY` | unset | When set, protects `/v1/traces` and `/api/*` |
| `MOLE_RETENTION_DAYS` | unset | Background pruning when set |
| `MOLE_ALERTS_CONFIG` | unset | Path to `mole.alerts.json` |

Health endpoints: `GET /healthz`, `GET /readyz`.

## Develop

```bash
npm install
npm run typecheck
npm test
npm run build
```

## Links

- Website: https://mole.prushtech.com
- npm: https://www.npmjs.com/package/@prushtech/mole

## License

MIT © 2026 Prashant Singh Chauhan. See [LICENSE](LICENSE).
