import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { AuthGate } from "./components/AuthGate";
import { AgentGraph } from "./components/AgentGraph";
import { EmptyState } from "./components/EmptyState";
import { EnvPills } from "./components/EnvPills";
import { KindPills } from "./components/KindPills";
import { SearchModal } from "./components/SearchModal";
import { Sidebar } from "./components/Sidebar";
import { SpanInspector } from "./components/SpanInspector";
import { TraceTable } from "./components/TraceTable";
import { Waterfall } from "./components/Waterfall";
import { formatMs, formatTokens, formatUsd } from "./format";
import { useAuth } from "./hooks/useAuth";
import { useEvents } from "./hooks/useEvents";
import { useHashRoute } from "./hooks/useHashRoute";
import { useHotkeys } from "./hooks/useHotkeys";
import { buildSpanTree } from "./spanParse";
import type {
  AnalyticsSummary,
  CostModelRow,
  EnvFilter,
  InsightRow,
  RepoProfile,
  SessionRow,
  SpanKind,
  SpanRow,
  TraceRow,
  TriggerRow,
  ViewId,
} from "./types";

export function App() {
  const auth = useAuth();
  const { route, go } = useHashRoute();
  const [collapsed, setCollapsed] = useState(false);
  const [environment, setEnvironment] = useState<EnvFilter>("all");
  const [kind, setKind] = useState<SpanKind | null>(null);
  const [errorOnly, setErrorOnly] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [live, setLive] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [traces, setTraces] = useState<TraceRow[]>([]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [detailSpans, setDetailSpans] = useState<SpanRow[]>([]);
  const [detailTrace, setDetailTrace] = useState<TraceRow | null>(null);
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);
  const [busyTest, setBusyTest] = useState(false);
  const [costs, setCosts] = useState<CostModelRow[]>([]);
  const [triggers, setTriggers] = useState<TriggerRow[]>([]);
  const [insights, setInsights] = useState<InsightRow[]>([]);
  const [repoPath, setRepoPath] = useState(".");
  const [scanResult, setScanResult] = useState<RepoProfile | null>(null);
  const [diff, setDiff] = useState<string>("");
  const [agentMsg, setAgentMsg] = useState<string | null>(null);

  const refreshTraces = useCallback(async () => {
    const res = await api.listTraces({
      environment: environment === "all" ? undefined : environment,
      kind: kind ?? undefined,
      status: errorOnly ? "error" : undefined,
      session: route.sessionId ?? undefined,
      limit: 100,
    });
    setTraces(res.items);
  }, [environment, kind, errorOnly, route.sessionId]);

  const refreshDetail = useCallback(async (traceId: string) => {
    const data = await api.getTrace(traceId);
    setDetailTrace(data.trace);
    setDetailSpans(data.spans);
    setSelectedSpanId((prev) => {
      if (prev && data.spans.some((s) => s.span_id === prev)) return prev;
      return data.spans[0]?.span_id ?? null;
    });
  }, []);

  const refreshView = useCallback(async () => {
    if (!auth.authenticated) return;
    try {
      if (route.view === "traces") {
        await refreshTraces();
        if (route.traceId) await refreshDetail(route.traceId);
        else {
          setDetailTrace(null);
          setDetailSpans([]);
        }
      } else if (route.view === "sessions") {
        const res = await api.listSessions({
          environment: environment === "all" ? undefined : environment,
        });
        setSessions(res.items);
      } else if (route.view === "analytics") {
        setAnalytics(
          await api.analytics(environment === "all" ? undefined : environment)
        );
      } else if (route.view === "agent") {
        const [t, i] = await Promise.all([api.listTriggers(), api.insights()]);
        setTriggers(t.items);
        setInsights(i.items);
      } else if (route.view === "costs") {
        setCosts((await api.costModels()).items);
      }
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    }
  }, [auth.authenticated, route, environment, refreshTraces, refreshDetail]);

  useEffect(() => {
    void refreshView();
  }, [refreshView]);

  useEvents(auth.authenticated, (event, data) => {
    if (event === "connected") setLive(true);
    if (event === "ping") setLive(true);
    if (event === "trace.ingested") void refreshView();
    if (event === "trigger.fired") {
      const d = data as { triggerName?: string };
      setToast(`Trigger fired: ${d.triggerName ?? "rule"}`);
      void refreshView();
    }
  });

  const tree = useMemo(() => buildSpanTree(detailSpans), [detailSpans]);
  const flatIds = useMemo(() => detailSpans.map((s) => s.span_id), [detailSpans]);
  const selectedSpan = detailSpans.find((s) => s.span_id === selectedSpanId) ?? null;

  useHotkeys(auth.authenticated && !searchOpen, {
    onSearch: () => setSearchOpen(true),
    onEscape: () => setSearchOpen(false),
    onNext: () => {
      if (!flatIds.length) return;
      const idx = Math.max(0, flatIds.indexOf(selectedSpanId ?? flatIds[0]!));
      setSelectedSpanId(flatIds[Math.min(flatIds.length - 1, idx + 1)]!);
    },
    onPrev: () => {
      if (!flatIds.length) return;
      const idx = Math.max(0, flatIds.indexOf(selectedSpanId ?? flatIds[0]!));
      setSelectedSpanId(flatIds[Math.max(0, idx - 1)]!);
    },
  });

  const emitTest = async () => {
    setBusyTest(true);
    try {
      const res = await api.testTrace(environment === "all" ? undefined : environment);
      setToast(`Emitted ${res.spanCount} spans (${res.environments.join(", ")})`);
      go("#/traces");
      await refreshView();
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyTest(false);
    }
  };

  if (!auth.ready) {
    return <div className="auth-screen muted">Opening the burrow…</div>;
  }
  if (auth.required && !auth.authenticated) {
    return <AuthGate error={auth.error} onLogin={auth.login} />;
  }

  return (
    <div className="shell">
      <Sidebar
        collapsed={collapsed}
        view={route.view}
        live={live}
        onToggle={() => setCollapsed((v) => !v)}
        onNavigate={(view: ViewId) => go(`#/${view}`)}
      />
      <div className="main">
        <header className="topbar">
          <h1>
            {route.view === "traces" && (route.traceId ? "Trace detail" : "Traces")}
            {route.view === "sessions" && "Sessions"}
            {route.view === "analytics" && "Analytics"}
            {route.view === "agent" && "Mole Agent & Triggers"}
            {route.view === "costs" && "Cost models"}
          </h1>
          <EnvPills value={environment} onChange={setEnvironment} />
          {route.view === "traces" && (
            <KindPills
              kind={kind}
              errorOnly={errorOnly}
              onKind={setKind}
              onErrorOnly={setErrorOnly}
            />
          )}
          <button className="ghost-btn" onClick={() => setSearchOpen(true)} title="⌘K /">
            Search ⌘K
          </button>
          {auth.required && (
            <button className="ghost-btn" onClick={auth.logout}>
              Lock
            </button>
          )}
        </header>

        <div className="content">
          {route.view === "traces" && !route.traceId && (
            traces.length === 0 ? (
              <EmptyState
                title="No traces in this layer yet"
                body="Start Mole, point OTEL_EXPORTER_OTLP_ENDPOINT at 127.0.0.1:4318, or emit a sample agent run."
                actionLabel="Run mole test"
                busy={busyTest}
                onAction={emitTest}
              />
            ) : (
              <>
                <TracesAnalyticsBar environment={environment} />
                <TraceTable
                  items={traces}
                  onOpen={(id) => go(`#/traces/${id}`)}
                />
              </>
            )
          )}

          {route.view === "traces" && route.traceId && detailTrace && (
            <div className="panel-grid" style={{ gap: "1rem" }}>
              <div className="card">
                <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", alignItems: "center" }}>
                  <button className="ghost-btn" onClick={() => go("#/traces")}>
                    ← Back
                  </button>
                  <strong>{detailTrace.root_span_name}</strong>
                  <span className={`env-chip env-${detailTrace.environment}`}>
                    {detailTrace.environment}
                  </span>
                  <span className="muted mono">{detailTrace.trace_id}</span>
                  <span className="muted">
                    {formatMs(detailTrace.duration_ms)} · {formatTokens(detailTrace.total_tokens)} ·{" "}
                    {formatUsd(detailTrace.estimated_cost_usd)}
                  </span>
                </div>
              </div>
              <div className="trace-detail-grid">
                <div className="card">
                  <h3>Span waterfall</h3>
                  <Waterfall
                    tree={tree}
                    spans={detailSpans}
                    selectedId={selectedSpanId}
                    onSelect={setSelectedSpanId}
                  />
                </div>
                <div className="card">
                  <h3>Agent execution graph</h3>
                  <AgentGraph
                    spans={detailSpans}
                    selectedId={selectedSpanId}
                    onSelect={setSelectedSpanId}
                  />
                </div>
                <div className="card inspector-card">
                  <h3>Span inspector</h3>
                  <SpanInspector span={selectedSpan} />
                </div>
              </div>
            </div>
          )}

          {route.view === "sessions" && (
            sessions.length === 0 ? (
              <EmptyState
                title="No sessions yet"
                body="Sessions appear when spans carry session.id. Emit a test trace to seed one."
                onAction={emitTest}
                busy={busyTest}
              />
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Session</th>
                      <th>Project</th>
                      <th>Env</th>
                      <th>Traces</th>
                      <th>Tokens</th>
                      <th>Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sessions.map((s) => (
                      <tr
                        key={s.session_id}
                        onClick={() => go(`#/sessions/${s.session_id}`)}
                      >
                        <td className="mono">{s.session_id}</td>
                        <td>{s.project_name ?? "—"}</td>
                        <td>
                          <span className={`env-chip env-${s.environment}`}>{s.environment}</span>
                        </td>
                        <td>{s.trace_count}</td>
                        <td>{formatTokens(s.total_tokens)}</td>
                        <td>{formatUsd(s.estimated_cost_usd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}

          {route.view === "analytics" && analytics && (
            <div className="panel-grid three">
              <div className="card">
                <div className="stat-label">Traces</div>
                <div className="stat">{analytics.totalTraces}</div>
                <div className="muted">spans {analytics.totalSpans}</div>
              </div>
              <div className="card">
                <div className="stat-label">Latency p50 / p95</div>
                <div className="stat">
                  {formatMs(analytics.p50LatencyMs)} / {formatMs(analytics.p95LatencyMs)}
                </div>
                <div className="muted">error rate {(analytics.errorRate * 100).toFixed(1)}%</div>
              </div>
              <div className="card">
                <div className="stat-label">Tokens / cost</div>
                <div className="stat">{formatTokens(analytics.totalTokens)}</div>
                <div className="muted">{formatUsd(analytics.estimatedCostUsd)}</div>
              </div>
              <div className="card">
                <h3>By environment</h3>
                {analytics.byEnvironment.map((e) => (
                  <div key={e.environment} className="list-item">
                    <header>
                      <span className={`env-chip env-${e.environment}`}>{e.environment}</span>
                      <span className="muted">
                        {e.count} traces · {e.errors} errors
                      </span>
                    </header>
                  </div>
                ))}
              </div>
              <div className="card">
                <h3>By model</h3>
                {analytics.byModel.map((m) => (
                  <div key={m.model} className="list-item">
                    <header>
                      <strong>{m.model}</strong>
                      <span className="muted">
                        {m.count} · {formatTokens(m.tokens)} · {formatUsd(m.cost)}
                      </span>
                    </header>
                  </div>
                ))}
              </div>
              <div className="card">
                <h3>By span kind</h3>
                {analytics.byKind.map((k) => (
                  <div key={k.kind} className="list-item">
                    <header>
                      <strong>{k.kind}</strong>
                      <span className="muted">
                        {k.count} · avg {formatMs(k.avgMs)} · {k.errorCount} err
                      </span>
                    </header>
                  </div>
                ))}
              </div>
            </div>
          )}

          {route.view === "agent" && (
            <div className="panel-grid two">
              <div className="card">
                <h3>Repo setup</h3>
                <div className="form-row">
                  <input value={repoPath} onChange={(e) => setRepoPath(e.target.value)} />
                  <button
                    className="btn"
                    onClick={async () => {
                      try {
                        setScanResult(await api.scan(repoPath));
                        setAgentMsg("Scan complete");
                      } catch (err) {
                        setAgentMsg(String(err));
                      }
                    }}
                  >
                    Scan
                  </button>
                  <button
                    className="btn"
                    onClick={async () => {
                      try {
                        const p = await api.propose(repoPath);
                        setDiff(p.unifiedDiff);
                        setScanResult(p.profile);
                        setAgentMsg(
                          p.dirtyFiles.length
                            ? `Dirty files: ${p.dirtyFiles.join(", ")}`
                            : "Diff ready"
                        );
                      } catch (err) {
                        setAgentMsg(String(err));
                      }
                    }}
                  >
                    Propose
                  </button>
                  <button
                    className="btn primary"
                    onClick={async () => {
                      try {
                        await api.apply(repoPath);
                        setAgentMsg("Applied. Use Undo to revert.");
                      } catch (err) {
                        setAgentMsg(String(err));
                      }
                    }}
                  >
                    Apply
                  </button>
                  <button
                    className="btn"
                    onClick={async () => {
                      try {
                        await api.undo(repoPath);
                        setAgentMsg("Reverted");
                      } catch (err) {
                        setAgentMsg(String(err));
                      }
                    }}
                  >
                    Undo
                  </button>
                  <button className="btn" disabled={busyTest} onClick={emitTest}>
                    Test trace
                  </button>
                </div>
                {agentMsg && <p className="muted">{agentMsg}</p>}
                {scanResult && (
                  <div className="list-item">
                    <div>
                      SDKs:{" "}
                      {scanResult.sdks.map((s) => `${s.name}(${s.ecosystem})`).join(", ") || "none"}
                    </div>
                    <div className="muted">
                      {scanResult.scannedFiles} files · {scanResult.callSites.length} call sites
                    </div>
                  </div>
                )}
                {diff && <pre className="pre-block">{diff}</pre>}
              </div>
              <div className="card">
                <h3>Triggers</h3>
                {triggers.map((t) => (
                  <div key={t.id} className="list-item">
                    <header>
                      <strong>{t.name}</strong>
                      <span className="badge">{t.action_type}</span>
                    </header>
                    <div className="muted mono">{t.match_json}</div>
                    <div className="form-row">
                      <button
                        className="ghost-btn"
                        onClick={() =>
                          api
                            .patchTrigger(t.id, { enabled: !t.enabled })
                            .then(() => refreshView())
                        }
                      >
                        {t.enabled ? "Disable" : "Enable"}
                      </button>
                      <button
                        className="ghost-btn"
                        onClick={() => api.runTrigger(t.id).then(() => refreshView())}
                      >
                        Run
                      </button>
                    </div>
                  </div>
                ))}
                <h3 style={{ marginTop: "1rem" }}>Underground insights</h3>
                {insights.map((i) => (
                  <div key={i.id} className="list-item">
                    <header>
                      <strong>{i.title}</strong>
                      <span className={`badge ${i.severity}`}>{i.severity}</span>
                    </header>
                    <div className="muted">{i.body}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {route.view === "costs" && (
            <div className="card">
              <h3>Editable model cost estimates (USD / 1M tokens)</h3>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Pattern</th>
                      <th>Input / 1M</th>
                      <th>Output / 1M</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {costs.map((c) => (
                      <CostRow key={c.id} row={c} onSaved={(r) => setCosts((all) => all.map((x) => (x.id === r.id ? r : x)))} />
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>

      <SearchModal
        open={searchOpen}
        environment={environment}
        onClose={() => setSearchOpen(false)}
        onPick={(id) => {
          setSearchOpen(false);
          go(`#/traces/${id}`);
        }}
      />

      {toast && (
        <div className="toast" onClick={() => setToast(null)} role="status">
          {toast}
        </div>
      )}
    </div>
  );
}

function TracesAnalyticsBar(props: { environment: EnvFilter }) {
  const [stats, setStats] = useState<AnalyticsSummary | null>(null);
  useEffect(() => {
    api
      .analytics(props.environment === "all" ? undefined : props.environment)
      .then(setStats)
      .catch(() => setStats(null));
  }, [props.environment]);
  if (!stats) return null;
  return (
    <div className="analytics-bar">
      <div>
        <div className="stat-label">Traces</div>
        <div className="stat sm">{stats.totalTraces}</div>
      </div>
      <div>
        <div className="stat-label">p50 / p95</div>
        <div className="stat sm">
          {formatMs(stats.p50LatencyMs)} / {formatMs(stats.p95LatencyMs)}
        </div>
      </div>
      <div>
        <div className="stat-label">Error rate</div>
        <div className="stat sm">{(stats.errorRate * 100).toFixed(0)}%</div>
      </div>
      <div>
        <div className="stat-label">Tokens</div>
        <div className="stat sm">{formatTokens(stats.totalTokens)}</div>
      </div>
      <div>
        <div className="stat-label">Est. cost</div>
        <div className="stat sm">{formatUsd(stats.estimatedCostUsd)}</div>
      </div>
      {stats.byEnvironment.slice(0, 3).map((e) => (
        <div key={e.environment}>
          <div className="stat-label">{e.environment}</div>
          <div className="stat sm">{e.count}</div>
        </div>
      ))}
    </div>
  );
}

function CostRow(props: {
  row: CostModelRow;
  onSaved: (row: CostModelRow) => void;
}) {
  const [input, setInput] = useState(String(props.row.input_per_1m));
  const [output, setOutput] = useState(String(props.row.output_per_1m));
  return (
    <tr>
      <td className="mono">{props.row.model_pattern}</td>
      <td>
        <input value={input} onChange={(e) => setInput(e.target.value)} style={{ width: 90 }} />
      </td>
      <td>
        <input value={output} onChange={(e) => setOutput(e.target.value)} style={{ width: 90 }} />
      </td>
      <td>
        <button
          className="ghost-btn"
          onClick={async () => {
            const saved = await api.saveCostModel({
              modelPattern: props.row.model_pattern,
              inputPer1m: Number(input),
              outputPer1m: Number(output),
            });
            props.onSaved(saved);
          }}
        >
          Save
        </button>
      </td>
    </tr>
  );
}
