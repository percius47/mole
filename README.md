# Mole

**Follow your AI agents underground.**

Mole is a clean-room, MIT-licensed OpenTelemetry tracer, local web dashboard, CLI, and underground setup/insights agent for LLM apps. Run it on your laptop in one command, or self-host on AWS across `prod`, `staging`, and `dev`.

> Not affiliated with Arize AI.

## Quickstart

```bash
# From this repo
npm install
npm run build
npx @prushtech/mole start          # http://127.0.0.1:4318

# In another terminal — explore the UI immediately
npx @prushtech/mole test           # emits realistic multi-env agent traces

# Instrument a target repo
npx @prushtech/mole scan .
npx @prushtech/mole init .         # dry-run unified diff (default)
npx @prushtech/mole init . --apply
npx @prushtech/mole undo .
```

Point any OTLP exporter at Mole:

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
# Optional when hosting remotely:
# export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer $MOLE_API_KEY"
# export MOLE_ENVIRONMENT=prod
```

## What you get

- **OTLP ingest** on `POST /v1/traces` — JSON **and** Protobuf (`application/x-protobuf`)
- **GenAI + OpenInference** attribute normalization into SQLite (WAL) with raw JSON preserved
- **Projects, sessions, environments** (`prod` / `staging` / `dev`)
- **Dashboard** — live SSE traces, span waterfall, agent execution graph, rich inspector, annotations, cost models, analytics
- **Underground agent** — `mole scan` / `mole init` / `mole undo`
- **Deterministic triggers** — latency, token budget, error burst, tool loops, PII/secret patterns → `notify_ui` / webhook / shell / email / Slack / WhatsApp
- **Autonomous watchdog** — `mole watch` HTTP health + span-silence monitors with native alert channels (Resend/SMTP email, Slack, Meta WhatsApp Cloud API)
- **AWS self-hosting** — Docker, Compose, CloudFormation EC2 kit with Bearer auth + retention

## Pricing

| Tier | Price | What you get |
|---|---|---|
| **Open Source (MIT)** | Free | Self-host locally or on AWS. Bring your own LLM API key (BYOK) to run optional Mole underground agent LLM features. |
| **Mole Cloud** | Starting at **$10/mo** | Managed hosting + managed Mole agent with included monthly credits, then pay-as-you-go credit top-ups. Early access / waitlist — no fake checkout. |

Contact `hello@prushtech.com` for Mole Cloud early access.

## CLI

| Command | Description |
|---|---|
| `mole start [--host] [--port] [--db] [--config] [--no-open]` | Launch server + UI (watchdog if monitors configured) |
| `mole watch [--config] [--port]` | Collector + autonomous health/silence watchdog |
| `mole alerts init \| test` | Write example alerts config / send or dry-run test alerts |
| `mole scan [path]` | Deterministic SDK / call-site scan |
| `mole init [path] [--apply] [--force]` | Preview or apply bootstrap (`mole_tracing.ts` / `.py`) |
| `mole undo [path]` | Revert last applied init patch |
| `mole test [--env prod\|staging\|dev]` | Emit a realistic multi-span agent trace |
| `mole trigger list\|add\|run` | Manage deterministic triggers |

## Architecture

```text
mole/
├── src/
│   ├── cli/           # mole CLI
│   ├── server/        # Hono OTLP + REST + SSE + SQLite
│   ├── agent/         # scanner, templates, patcher, triggers
│   └── shared/
├── packages/design-system/   # burrow theme shared by UI + landing
├── apps/web/                 # React dashboard
├── apps/landing/             # mole.prushtech.com
├── deploy/aws/               # Docker/CFN self-hosting
└── tests/
```

Single process binds `MOLE_HOST:MOLE_PORT` (default `127.0.0.1:4318`), serves OTLP + API + SPA, stores traces in SQLite WAL at `MOLE_DB_PATH` (default `.mole/traces.db`).

## Environment variables

| Var | Default | Notes |
|---|---|---|
| `MOLE_HOST` | `127.0.0.1` | Use `0.0.0.0` in Docker/AWS |
| `MOLE_PORT` | `4318` | |
| `MOLE_DB_PATH` | `.mole/traces.db` | Persist on a volume in prod |
| `MOLE_API_KEY` | unset | When set, protects `/v1/traces` and `/api/*` |
| `MOLE_RETENTION_DAYS` | unset | Background pruning when set |
| `MOLE_CORS_ORIGIN` | permissive | Comma-separated or `*` |
| `MOLE_ALERTS_CONFIG` | unset | Path to optional `mole.alerts.json` |

Health checks for load balancers: `GET /healthz`, `GET /readyz`. Monitor status: `GET /api/monitors`.

## AWS self-hosting

See [`deploy/aws/README.md`](deploy/aws/README.md) for Docker Compose and CloudFormation EC2 (`t3.small` / `t4g.small`) steps.

```bash
export MOLE_API_KEY=... KEY_NAME=my-keypair
./deploy/aws/deploy-ec2.sh
```

## Landing page

`apps/landing` is the static/Vite site for **https://mole.prushtech.com**.

```bash
npm run build:landing
npm run dev --workspace=@mole/landing
```

## Develop / test

```bash
npm install
npm run typecheck
npm test
npm run build
```

## License

MIT © 2026 Prashant Singh Chauhan — see [`LICENSE`](LICENSE).

Clean-room implementation: zero code, schemas, or UI copied from Arize Phoenix. Uses only public OpenTelemetry OTLP specs and public `gen_ai.*` / `openinference.*` semantic convention keys. **Not affiliated with Arize AI.**
