import { useMemo, useState } from "react";
import {
  Button,
  EnvPill,
  KindBadge,
  SectionHeading,
  sampleTrace,
  spanDepth,
  type SampleSpan,
} from "@mole/design-system";

const SCAN_SCRIPT = [
  { cmd: true, text: "mole scan ." },
  { cmd: false, text: "{" },
  { cmd: false, text: '  "repoPath": ".",' },
  { cmd: false, text: '  "languages": ["typescript"],' },
  { cmd: false, text: '  "sdks": [{ "name": "openai", "ecosystem": "npm" }],' },
  { cmd: false, text: '  "entrypoints": [{ "file": "src/index.ts" }],' },
  { cmd: false, text: '  "callSites": [{ "file": "src/index.ts", "line": 18 }]' },
  { cmd: false, text: "}" },
];

function diagnose(span: SampleSpan) {
  const causes: string[] = [];
  const suggestions: string[] = [];
  if (span.status === "error") {
    causes.push(`Span status is error${span.statusMessage ? `: ${span.statusMessage}` : ""}`);
    suggestions.push("Inspect Events/Exceptions and upstream tool outputs.");
  }
  if (span.durationMs >= 5000) {
    causes.push(`High latency (${span.durationMs.toFixed(0)}ms)`);
    suggestions.push("Check model choice, prompt size, and downstream tool latency.");
  }
  if ((span.totalTokens ?? 0) >= 8000) {
    causes.push(`Large token usage (${span.totalTokens})`);
    suggestions.push("Trim context / retrieved chunks; consider a smaller model.");
  }
  if (causes.length === 0) {
    causes.push("No deterministic anomaly heuristics matched.");
    suggestions.push("Compare with sibling spans in the waterfall and agent graph.");
  }
  return {
    summary: `${span.kind.toUpperCase()} span "${span.name}" in ${sampleTrace.environment}: ${causes[0]}`,
    causes,
    suggestions,
  };
}

export function SampleStudio() {
  const [selectedId, setSelectedId] = useState(sampleTrace.spans[5]?.spanId ?? sampleTrace.spans[0].spanId);
  const [tab, setTab] = useState<"io" | "attrs" | "events">("io");
  const [diag, setDiag] = useState<ReturnType<typeof diagnose> | null>(null);
  const [scanLines, setScanLines] = useState(0);
  const [scanning, setScanning] = useState(false);

  const selected = sampleTrace.spans.find((s) => s.spanId === selectedId) ?? sampleTrace.spans[0];
  const maxEnd = sampleTrace.durationMs;

  const graph = useMemo(
    () =>
      sampleTrace.spans.map((span) => ({
        ...span,
        depth: spanDepth(span, sampleTrace.spans),
      })),
    []
  );

  function selectSpan(id: string) {
    setSelectedId(id);
    setDiag(null);
    setTab("io");
  }

  function runScan() {
    setScanning(true);
    setScanLines(0);
    let i = 0;
    const timer = window.setInterval(() => {
      i += 1;
      setScanLines(i);
      if (i >= SCAN_SCRIPT.length) {
        window.clearInterval(timer);
        setScanning(false);
      }
    }, 140);
  }

  return (
    <section className="section" id="sample">
      <div className="mole-wrap">
        <SectionHeading eyebrow="Interactive sample" title="A support-agent run, underground.">
          This preview is an interactive sample of a synthetic trace: agent → retriever → llm → tool → llm, plus one error span. It is labeled sample data and is not a live collector.
        </SectionHeading>

        <div className="sample-meta">
          <EnvPill env={sampleTrace.environment} />
          <span className="mole-mono">{sampleTrace.serviceName}</span>
          <span className="mole-muted">{sampleTrace.durationMs} ms</span>
          <span className="mole-muted">{sampleTrace.totalTokens} tokens</span>
          <KindBadge kind="err" error />
        </div>

        <div className="sample-grid">
          <div className="sample-pane mole-card">
            <h3>Trace waterfall</h3>
            <div className="waterfall">
              {sampleTrace.spans.map((span) => {
                const left = (span.startMs / maxEnd) * 100;
                const width = Math.max(4, (span.durationMs / maxEnd) * 100);
                const depth = spanDepth(span, sampleTrace.spans);
                return (
                  <button
                    key={span.spanId}
                    type="button"
                    className={`waterfall-row ${span.spanId === selected.spanId ? "is-active" : ""}`}
                    onClick={() => selectSpan(span.spanId)}
                  >
                    <span className="waterfall-name" style={{ paddingLeft: depth * 14 }}>
                      <KindBadge kind={span.kind} error={span.status === "error"} />
                      {span.name}
                    </span>
                    <span className="waterfall-track">
                      <span
                        className={`waterfall-bar kind-${span.status === "error" ? "err" : span.kind}`}
                        style={{ left: `${left}%`, width: `${width}%` }}
                      />
                    </span>
                    <span className="waterfall-ms">{span.durationMs}ms</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="sample-pane mole-card">
            <h3>Agent execution graph</h3>
            <div className="graph">
              {graph.map((span) => (
                <button
                  key={span.spanId}
                  type="button"
                  className={`graph-node ${span.spanId === selected.spanId ? "is-active" : ""}`}
                  style={{ marginLeft: span.depth * 22 }}
                  onClick={() => selectSpan(span.spanId)}
                >
                  <KindBadge kind={span.kind} error={span.status === "error"} />
                  <span>{span.name}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="sample-pane mole-card inspector">
            <div className="inspector-head">
              <h3>Span inspector</h3>
              <KindBadge kind={selected.kind} error={selected.status === "error"} />
            </div>
            <p className="mole-mono inspector-title">{selected.name}</p>
            <div className="inspector-tabs">
              {(["io", "attrs", "events"] as const).map((id) => (
                <button key={id} type="button" className={tab === id ? "is-active" : ""} onClick={() => setTab(id)}>
                  {id === "io" ? "Messages/IO" : id === "attrs" ? "Attributes" : "Events/Errors"}
                </button>
              ))}
            </div>
            {tab === "io" ? (
              <div className="inspector-body">
                <p>
                  <strong>Input.</strong> {selected.inputPreview}
                </p>
                <p>
                  <strong>Output.</strong> {selected.outputPreview}
                </p>
                {selected.model ? (
                  <p className="mole-muted">
                    {selected.provider} · {selected.model} · {selected.totalTokens} tokens
                  </p>
                ) : null}
              </div>
            ) : null}
            {tab === "attrs" ? (
              <pre className="inspector-json">{JSON.stringify(selected.attributes, null, 2)}</pre>
            ) : null}
            {tab === "events" ? (
              <div className="inspector-body">
                {selected.statusMessage ? <p className="err-text">{selected.statusMessage}</p> : null}
                {selected.events?.map((ev) => (
                  <p key={ev.name}>
                    <strong>{ev.name}.</strong> {ev.message}
                  </p>
                )) ?? <p className="mole-muted">No events on this span.</p>}
              </div>
            ) : null}
            <Button
              variant="secondary"
              onClick={() => setDiag(diagnose(selected))}
            >
              Diagnose Span
            </Button>
            {diag ? (
              <div className="diag-box">
                <p>{diag.summary}</p>
                <ul>
                  {diag.causes.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
                <ul>
                  {diag.suggestions.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </div>

        <div className="scan-sim mole-card">
          <div className="scan-head">
            <h3>mole scan terminal simulator</h3>
            <Button variant="primary" onClick={runScan} disabled={scanning}>
              {scanning ? "Scanning…" : "Run mole scan ."}
            </Button>
          </div>
          <pre className="scan-term" aria-live="polite">
            {scanLines === 0
              ? "$ mole scan .\n# Interactive sample — not a live scan of your machine."
              : SCAN_SCRIPT.slice(0, scanLines)
                  .map((line) => (line.cmd ? `$ ${line.text}` : line.text))
                  .join("\n")}
          </pre>
        </div>
      </div>
    </section>
  );
}
