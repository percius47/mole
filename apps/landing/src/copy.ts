export const GITHUB_URL = "https://github.com/percius47/mole";

export const HERO = {
  eyebrow: "MCP-Native AI Agent Tracer · MIT Open Source",
  h1: "Follow your AI agents underground.",
  subhead:
    "Mole is an open-source OTLP tracer with mole init (auto or selective), zero-LLM deterministic triggers, and a built-in MCP server so Claude Code, Cursor, and OpenAI/Codex can query traces directly—no LLM cost inside Mole.",
  primaryCta: "mole start",
  cloneHint:
    "From a GitHub clone: npm install && npx tsx src/cli/index.ts start. After install, mole start. Connect agents with mole mcp or POST /mcp.",
  micro: "OTLP · SQLite · MCP tools · Zero-LLM triggers · MIT · No cloud account required",
};

export const WHY = {
  heading: "Your agents do their weirdest work underground.",
  paragraphs: [
    "When an AI agent fails, the bug is rarely on the surface. It is three tool calls deep—a malformed argument, a silent retry, a prompt that ballooned in tokens, or a model call that hung while your app waited.",
    "Most tracing tools force a bad trade: send your prompts and tool payloads to someone else's cloud, or self-host a source-available stack with license strings attached.",
    "Mole takes the burrow route. It is built from scratch under the MIT license on standard OpenTelemetry. It lives in a single SQLite file on your machine—or on your own AWS instance when you want always-on monitoring—and does the dirty setup work underground without hijacking your codebase or asking for a cloud login.",
  ],
};

export const FEATURES = [
  {
    title: "Clean-Room OTLP Tracer & Local Dashboard (MIT)",
    kicker: "Built from scratch on public OpenTelemetry specs. Zero cloud lock-in.",
    items: [
      {
        label: "Drop-in OTLP ingest",
        body: "Listens on POST /v1/traces at 127.0.0.1:4318 (OTLP HTTP/JSON + Protobuf), so OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 works out of the box.",
      },
      {
        label: "GenAI + OpenInference ready",
        body: "Normalizes both OpenTelemetry GenAI (gen_ai.*) and OpenInference (openinference.*) attributes into indexed SQLite (WAL mode) while keeping the full raw attributes JSON intact.",
      },
      {
        label: "Live trace list",
        body: "Streams incoming traces over SSE with filters for service, model, error-only runs, and text search.",
      },
      {
        label: "Span waterfall & inspector",
        body: "Inspect indented span trees with relative timeline bars, kind badges (LLM, TOOL, AGENT, ERR), formatted Messages/IO, searchable Attributes JSON, Events/Errors, latency and token rollups, and an opt-in Diagnose Span action.",
      },
    ],
  },
  {
    title: "The Underground Agent (scan, init, undo)",
    kicker: "Hands-off instrumentation that respects your repo.",
    items: [
      {
        label: "Zero-token repo scanner",
        body: "mole scan walks your repo (respecting .gitignore), reads package.json, pyproject.toml, and requirements.txt, and maps your LLM SDKs (openai, anthropic, @anthropic-ai/sdk, Vercel ai, langchain, llamaindex, google-genai, litellm, @opentelemetry/*) and top call sites without spending a single LLM token.",
      },
      {
        label: "Non-destructive 1-line bootstrap",
        body: "mole init --mode auto|selective generates mole_tracing.py / mole_tracing.ts with withMoleTrace / @mole.trace helpers plus MOLE_INCLUDE_* / MOLE_EXCLUDE_* / MOLE_SAMPLE_RATE filters. Preview as a unified diff, then mole undo to revert cleanly—no silent npm/pip installs.",
      },
      {
        label: "Built-in MCP server",
        body: "mole mcp (stdio) and POST /mcp expose list_traces, get_trace, get_errors, get_trigger_alerts, get_analytics, and setup_guide so Claude Code, Cursor, and OpenAI/Codex can query Mole with zero LLM cost inside Mole.",
      },
      {
        label: "Deterministic triggers",
        body: "Set ingest-time rules on status, span_kind, min_duration_ms, min_tokens, service_name, and model_contains with per-trigger cooldown_sec. Fire UI alerts, webhooks, or your own shell commands—no LLM in the hot path.",
      },
    ],
  },
  {
    title: "Laptop to AWS, Same Burrow",
    kicker: "Start locally in seconds. Keep watching in prod, staging, and dev.",
    items: [
      {
        label: "One-command local mode",
        body: "mole start binds to 127.0.0.1:4318 with local SQLite storage and zero accounts—built for fast iteration on your laptop.",
      },
      {
        label: "Clean AWS self-hosting",
        body: "Ready for continuous monitoring across prod, staging, and dev? Deploy the same Mole server into your own AWS account with the included Docker + CloudFormation/EC2 kit (Dockerfile, docker-compose.yml, deploy/aws/cloudformation-ec2.yaml, deploy/aws/deploy-ec2.sh), complete with Bearer-token auth and configurable trace retention.",
      },
      {
        label: "Your traces stay in your burrow",
        body: "Prompts, tool arguments, and model outputs never leave your laptop or your AWS VPC.",
      },
    ],
  },
];

export const LOCAL_COMMANDS = `# Clone and install from GitHub
git clone https://github.com/percius47/mole.git
cd mole
npm install

# Start from the repo checkout
npx tsx src/cli/index.ts start

# After npm run build, the CLI is available as:
# mole start
# If the package is published:
# npx @prushtech/mole start

# 1. Start the local OTLP collector + dashboard (127.0.0.1:4318)
mole start

# 2. Scan your repo for LLM SDKs & call sites (0 LLM tokens)
mole scan .

# 3. Preview the 1-line bootstrap diff, then apply when ready
mole init . --apply

# 4. Send a synthetic LLM + tool trace to verify the pipeline
mole test

# 5. Want it out of your repo? Clean one-command rollback
mole undo .`;

export const AWS_DOCKER = `docker run -d --name mole \\
  -p 4318:4318 \\
  -e MOLE_HOST=0.0.0.0 \\
  -e MOLE_API_KEY="your-bearer-token" \\
  -e MOLE_RETENTION_DAYS="14" \\
  -v mole-data:/data \\
  -e MOLE_DB_PATH=/data/traces.db \\
  ghcr.io/percius47/mole:latest`;

export const AWS_CFN = `aws cloudformation deploy \\
  --template-file deploy/aws/cloudformation-ec2.yaml \\
  --stack-name mole-prod \\
  --capabilities CAPABILITY_NAMED_IAM \\
  --parameter-overrides \\
    KeyName=my-keypair \\
    ApiKey=your-bearer-token \\
    InstanceType=t3.small \\
    RetentionDays=14`;

export const PRICING = {
  eyebrow: "Pricing",
  title: "Dig free. Cloud when you are ready.",
  subhead:
    "Self-host Mole under MIT forever, or join Mole Cloud early access for managed hosting.",
  tiers: [
    {
      id: "oss",
      name: "Open Source",
      kicker: "MIT — Free forever",
      price: "Free forever",
      priceNote: "MIT license",
      blurb:
        "Self-host locally or on your own AWS. Built-in MCP server, selective mole init, and zero-LLM triggers included—no API key required for core tracing.",
      features: [
        "Full OTLP tracer + local dashboard",
        "MCP stdio + HTTP for Claude, Cursor, Codex",
        "mole init auto/selective + deterministic triggers",
        "Docker + CloudFormation/EC2 self-hosting kit",
      ],
      cta: "View on GitHub",
      featured: false,
    },
    {
      id: "cloud",
      name: "Mole Cloud",
      kicker: "Early Access — Managed hosting",
      price: "Join waitlist",
      priceNote: "managed hosting",
      blurb:
        "Managed Mole hosting across prod, staging, and dev. Join the early-access waitlist—pricing announced after we run real demo traces.",
      features: [
        "Hosted Mole for prod, staging, and dev",
        "Managed MCP endpoint for your agents",
        "Zero-ops upgrades & retention controls",
        "Early-access waitlist (no checkout yet)",
      ],
      cta: "Join early access",
      featured: true,
    },
  ],
};

export const FAQS = [
  {
    q: "Why build a clean-room MIT tracer instead of running Arize Phoenix?",
    a: "Arize Phoenix is distributed under Elastic License 2.0, which places restrictions on certain commercial/hosted uses. Mole is written from scratch under the permissive MIT license using only public OpenTelemetry OTLP specifications and public gen_ai.* and openinference.* semantic conventions—zero copied code, schemas, or UI components. Not affiliated with Arize AI.",
  },
  {
    q: "How do mole init and mole undo avoid messing up my repo?",
    a: "mole init defaults to a dry-run unified diff preview so you see every line before anything is written. For standard Python and TypeScript/JavaScript repos, it writes a standalone bootstrap file (mole_tracing.py or mole_tracing.ts) plus a 1-line import in your entrypoint, prints the install command instead of silently running pip or npm, checks for dirty files, and saves a rollback record so mole undo puts your repo back cleanly.",
  },
  {
    q: "Do I need an LLM API key to use Mole?",
    a: "No. Trace ingest, SQLite storage, the dashboard, mole scan/init, deterministic triggers, and the built-in MCP server (mole mcp / POST /mcp) run with zero LLM cost inside Mole. Coding agents query Mole over MCP; Mole itself never calls an LLM to answer those tools.",
  },
  {
    q: "What is the difference between Open Source and Mole Cloud?",
    a: "Open Source (MIT — Free forever) is self-hosted locally or on your AWS. Mole Cloud is early-access managed hosting—join the waitlist. Dollar pricing is hidden until we publish real demo-trace-backed plans; there is no fake checkout on the site.",
  },
  {
    q: "Which OTLP formats and SDKs work out of the box?",
    a: "Mole listens on POST /v1/traces at 127.0.0.1:4318 and accepts OTLP HTTP/JSON + Protobuf, normalizing both OTel GenAI (gen_ai.*) and OpenInference (openinference.*) attributes. mole scan detects openai, anthropic, @anthropic-ai/sdk, Vercel ai, langchain, llamaindex, google-genai, litellm, and @opentelemetry/* across package.json, pyproject.toml, and requirements.txt.",
  },
  {
    q: "How does local mode compare to AWS self-hosting?",
    a: "Local mode (mole start) binds to 127.0.0.1:4318 with a single local SQLite file in WAL mode—no auth or accounts needed while you develop. For continuous monitoring across prod, staging, and dev, the included Docker + CloudFormation/EC2 kit lets you run Mole on your own AWS account with Bearer-token auth (MOLE_API_KEY) and configurable trace retention.",
  },
  {
    q: "What is intentionally NOT in v1?",
    a: "Evals, datasets, a prompt playground, and an Electron/Tauri desktop wrapper. v1 focuses on clean-room OTLP tracing, non-destructive repo setup, deterministic triggers, and a clear path from self-host MIT to managed Mole Cloud.",
  },
  {
    q: "Who built Mole, and how can I contribute?",
    a: "Mole is a personal MIT open-source project by Prashant Singh Chauhan. Issues, bug reports, and pull requests are welcome on GitHub at https://github.com/percius47/mole.",
  },
];
