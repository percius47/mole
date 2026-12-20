import { useMemo, useState } from "react";
import { MoleCharacter } from "@mole/design-system";
import type { InsightRow, RepoProfile, TriggerRow, TriggerRunRow } from "../types";

const MCP_TOOLS = [
  "list_traces",
  "get_trace",
  "get_errors",
  "get_trigger_alerts",
  "get_analytics",
  "setup_guide",
] as const;

type TestTool = "list_traces" | "get_analytics";

function mcpEndpoint(): string {
  if (typeof window === "undefined") return "http://127.0.0.1:4318/mcp";
  return `${window.location.origin}/mcp`;
}

const NPX_MOLE_MCP = ["-y", "@prushtech/mole", "mcp"] as const;

function snippetClaude(url: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        mole: {
          command: "npx",
          args: [...NPX_MOLE_MCP],
          env: {},
        },
      },
      _httpAlternative: {
        url,
        note: "Or point an HTTP MCP client at POST /mcp",
      },
    },
    null,
    2
  );
}

function snippetCursor(url: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        mole: {
          command: "npx",
          args: [...NPX_MOLE_MCP],
          env: { MOLE_DB_PATH: ".mole/traces.db" },
        },
      },
      http: { url, transport: "http" },
    },
    null,
    2
  );
}

function snippetCodex(url: string): string {
  return JSON.stringify(
    {
      mole: {
        type: "stdio",
        command: "npx",
        args: [...NPX_MOLE_MCP],
      },
      moleHttp: {
        type: "http",
        url,
      },
    },
    null,
    2
  );
}

async function callMcpTool(name: TestTool): Promise<unknown> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const key = localStorage.getItem("mole.apiKey");
  if (key) headers.authorization = `Bearer ${key}`;
  const res = await fetch("/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: name === "list_traces" ? { limit: 5 } : { sinceHours: 24 },
      },
    }),
  });
  return res.json();
}

export function McpHub(props: {
  repoPath: string;
  onRepoPath: (v: string) => void;
  initMode: "auto" | "selective";
  onInitMode: (m: "auto" | "selective") => void;
  scanResult: RepoProfile | null;
  diff: string;
  agentMsg: string | null;
  onScan: () => void;
  onPropose: () => void;
  onApply: () => void;
  onUndo: () => void;
  onTestTrace: () => void;
  busyTest: boolean;
  triggers: TriggerRow[];
  insights: InsightRow[];
  triggerRuns: TriggerRunRow[];
  onOpenAlert: (traceId: string | null, spanId: string | null) => void;
  onToggleTrigger: (id: string, enabled: boolean) => void;
  onRunTrigger: (id: string) => void;
  onPatchWebhook: (id: string, url: string) => void;
  characterState: "idle" | "digging" | "scanning" | "found";
}) {
  const url = useMemo(() => mcpEndpoint(), []);
  const [copied, setCopied] = useState<string | null>(null);
  const [testTool, setTestTool] = useState<TestTool>("list_traces");
  const [testResult, setTestResult] = useState<string>("");
  const [testBusy, setTestBusy] = useState(false);

  const copy = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(null), 1600);
    } catch {
      setCopied("failed");
    }
  };

  const runTest = async () => {
    setTestBusy(true);
    try {
      const raw = await callMcpTool(testTool);
      setTestResult(JSON.stringify(raw, null, 2));
    } catch (err) {
      setTestResult(String(err));
    } finally {
      setTestBusy(false);
    }
  };

  return (
    <div className="mcp-hub">
      <div className="mcp-hub-hero">
        <MoleCharacter state={props.characterState} size={120} />
        <div>
          <h2>MCP &amp; Triggers</h2>
          <p className="muted">
            Plug Claude Code, Cursor, or OpenAI/Codex into Mole over MCP. Wire repos with{" "}
            <code>mole init</code> (auto or selective). Fire zero-LLM deterministic triggers.
          </p>
        </div>
      </div>

      <div className="panel-grid two">
        <div className="card">
          <h3>Connect Your Agent (MCP)</h3>
          <p className="muted mono">
            HTTP: POST {url} · stdio: npx -y @prushtech/mole mcp
          </p>
          <div className="mcp-tool-list">
            {MCP_TOOLS.map((t) => (
              <span key={t} className="burrow-pill">
                {t}
              </span>
            ))}
          </div>

          <div className="mcp-snippets">
            {(
              [
                ["Claude Code", snippetClaude(url)],
                ["Cursor", snippetCursor(url)],
                ["OpenAI / Codex", snippetCodex(url)],
              ] as const
            ).map(([label, text]) => (
              <div key={label} className="mcp-snippet">
                <header>
                  <strong>{label}</strong>
                  <button className="ghost-btn" onClick={() => void copy(label, text)}>
                    {copied === label ? "Copied" : "Copy JSON"}
                  </button>
                </header>
                <pre className="pre-block">{text}</pre>
              </div>
            ))}
          </div>

          <div className="mcp-test">
            <h4>Test MCP tool</h4>
            <div className="form-row">
              <select
                value={testTool}
                onChange={(e) => setTestTool(e.target.value as TestTool)}
              >
                <option value="list_traces">list_traces</option>
                <option value="get_analytics">get_analytics</option>
              </select>
              <button className="btn primary" disabled={testBusy} onClick={() => void runTest()}>
                {testBusy ? "Calling…" : "Run live against /mcp"}
              </button>
            </div>
            {testResult && <pre className="pre-block mcp-result">{testResult}</pre>}
          </div>
        </div>

        <div className="card">
          <h3>Repo Setup</h3>
          <p className="muted">
            <code>mole init</code> / <code>mole undo</code> — Auto instruments on boot; Selective only
            emits <code>withMoleTrace</code> / <code>@mole.trace</code>.
          </p>
          <div className="mode-toggle" role="group" aria-label="Init mode">
            <button
              type="button"
              className={props.initMode === "auto" ? "burrow-pill active" : "burrow-pill"}
              onClick={() => props.onInitMode("auto")}
            >
              Auto
            </button>
            <button
              type="button"
              className={props.initMode === "selective" ? "burrow-pill active" : "burrow-pill"}
              onClick={() => props.onInitMode("selective")}
            >
              Selective
            </button>
          </div>
          <label className="field repo-path-field">
            <span className="muted">Repo path</span>
            <input
              value={props.repoPath}
              onChange={(e) => props.onRepoPath(e.target.value)}
              spellCheck={false}
              placeholder="/path/to/your/agent"
            />
          </label>
          <div className="form-row">
            <button className="btn" onClick={props.onScan}>
              Scan
            </button>
            <button className="btn" onClick={props.onPropose}>
              Propose
            </button>
            <button className="btn primary" onClick={props.onApply}>
              Apply
            </button>
            <button className="btn" onClick={props.onUndo}>
              Undo
            </button>
            <button className="btn" disabled={props.busyTest} onClick={props.onTestTrace}>
              Test trace
            </button>
          </div>
          {props.agentMsg && <p className="muted">{props.agentMsg}</p>}
          {props.scanResult && (
            <div className="list-item">
              <div>
                SDKs:{" "}
                {props.scanResult.sdks.map((s) => `${s.name}(${s.ecosystem})`).join(", ") || "none"}
              </div>
              <div className="muted">
                {props.scanResult.scannedFiles} files · {props.scanResult.callSites.length} call sites ·
                mode {props.initMode}
              </div>
            </div>
          )}
          {props.diff && <pre className="pre-block">{props.diff}</pre>}
        </div>
      </div>

      <div className="card" style={{ marginTop: "1rem" }}>
        <h3>Deterministic Triggers (Zero-LLM)</h3>
        <p className="muted">
          Prod error burst · Latency spike · Token budget · Tool call loop · PII / secret pattern
        </p>
        <div className="panel-grid two">
          <div>
            {props.triggers.map((t) => {
              let webhook = "";
              try {
                const cfg = JSON.parse(t.action_config_json || "{}") as { url?: string };
                webhook = cfg.url ?? "";
              } catch {
                webhook = "";
              }
              return (
                <div key={t.id} className="list-item">
                  <header>
                    <strong>{t.name}</strong>
                    <span className="badge">{t.enabled ? "on" : "off"}</span>
                  </header>
                  <div className="muted mono">{t.match_json}</div>
                  <label className="field">
                    <span className="muted">Webhook URL (optional)</span>
                    <input
                      defaultValue={webhook}
                      placeholder="https://hooks.example.com/…"
                      onBlur={(e) => props.onPatchWebhook(t.id, e.target.value.trim())}
                    />
                  </label>
                  <div className="form-row">
                    <button
                      className="ghost-btn"
                      onClick={() => props.onToggleTrigger(t.id, !t.enabled)}
                    >
                      {t.enabled ? "Disable" : "Enable"}
                    </button>
                    <button className="ghost-btn" onClick={() => props.onRunTrigger(t.id)}>
                      Run now
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <div>
            <h4>Recent insights</h4>
            {props.triggerRuns.length === 0 && props.insights.length === 0 && (
              <p className="muted">No insights yet.</p>
            )}
            {props.triggerRuns.map((run) => {
              const traceId = run.traceId ?? run.trace_id;
              const spanId = run.spanId ?? run.span_id;
              const createdAt = run.createdAt ?? run.fired_at;
              const title =
                run.trigger_name ??
                props.triggers.find((t) => t.id === run.trigger_id)?.name ??
                run.trigger_id;
              const clickable = Boolean(traceId);
              return (
                <button
                  key={run.id}
                  type="button"
                  className={`list-item alert-row${clickable ? " clickable" : ""}`}
                  disabled={!clickable}
                  onClick={() => {
                    if (traceId) props.onOpenAlert(traceId, spanId);
                  }}
                  title={
                    clickable
                      ? `Open trace ${traceId}${spanId ? ` · span ${spanId}` : ""}`
                      : undefined
                  }
                >
                  <header>
                    <strong>{title}</strong>
                    <span className={`badge ${run.status === "error" ? "error" : run.status === "skipped" ? "warn" : ""}`}>
                      {run.status}
                    </span>
                  </header>
                  <div className="muted mono alert-meta">
                    {createdAt}
                    {traceId ? ` · trace ${traceId}` : ""}
                    {spanId ? ` · span ${spanId}` : ""}
                  </div>
                  {run.output_json && (
                    <div className="muted alert-body">
                      {(() => {
                        try {
                          const out = JSON.parse(run.output_json) as { message?: string };
                          return out.message ?? run.output_json.slice(0, 180);
                        } catch {
                          return run.output_json.slice(0, 180);
                        }
                      })()}
                    </div>
                  )}
                </button>
              );
            })}
            {props.triggerRuns.length === 0 &&
              props.insights.map((i) => (
                <button
                  key={i.id}
                  type="button"
                  className={`list-item alert-row${i.trace_id ? " clickable" : ""}`}
                  disabled={!i.trace_id}
                  onClick={() => {
                    if (i.trace_id) props.onOpenAlert(i.trace_id, i.span_id);
                  }}
                >
                  <header>
                    <strong>{i.title}</strong>
                    <span className={`badge ${i.severity}`}>{i.severity}</span>
                  </header>
                  <div className="muted mono alert-meta">
                    {i.created_at}
                    {i.trace_id ? ` · trace ${i.trace_id}` : ""}
                    {i.span_id ? ` · span ${i.span_id}` : ""}
                  </div>
                  <div className="muted alert-body">{i.body}</div>
                </button>
              ))}
          </div>
        </div>
      </div>
    </div>
  );
}
