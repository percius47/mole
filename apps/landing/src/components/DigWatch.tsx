import { useState } from "react";
import {
  SectionHeading,
  TUNNEL_LAYERS,
  TunnelCrossSection,
  type TunnelLayerId,
} from "@mole/design-system";

const LAYER_COPY: Record<TunnelLayerId, { title: string; body: string }> = {
  app: {
    title: "Your App",
    body: "Your agent, tools, and model calls run on the surface. When something stalls, the useful evidence is already underground—in span trees, prompts, and retries.",
  },
  init: {
    title: "mole init",
    body: "mole scan maps SDKs with zero LLM tokens. mole init previews a unified diff, writes mole_tracing.ts or mole_tracing.py, and adds a one-line entrypoint import. mole undo puts the repo back.",
  },
  otlp: {
    title: "OTLP Tunnel",
    body: "Point OTEL_EXPORTER_OTLP_ENDPOINT at Mole. POST /v1/traces accepts OTLP HTTP/JSON and Protobuf on port 4318, then stores normalized GenAI and OpenInference attributes in SQLite.",
  },
  waterfall: {
    title: "Live Trace Waterfall",
    body: "Incoming traces stream over SSE. Open a run to inspect the indented waterfall, timeline bars, kind badges, Messages/IO, attributes, events, and latency or token rollups.",
  },
  insights: {
    title: "Underground Insights",
    body: "Deterministic triggers watch errors, latency, and token spikes with cooldowns. Click Diagnose Span on a failing span for a bounded summary—bring your own LLM key only if you want an optional LLM pass.",
  },
};

export function DigWatch() {
  const [active, setActive] = useState<TunnelLayerId>("app");
  const index = TUNNEL_LAYERS.findIndex((l) => l.id === active);
  const progress = (index + 1) / TUNNEL_LAYERS.length;
  const copy = LAYER_COPY[active];

  return (
    <section className="section" id="dig">
      <div className="mole-wrap">
        <SectionHeading eyebrow="Interactive cross-section" title="Watch Mole dig">
          Click a layer to follow a run from your app down to underground insights.
        </SectionHeading>
        <div className="dig-grid">
          <TunnelCrossSection
            activeLayer={active}
            progress={progress}
            onSelect={setActive}
            className="dig-svg"
          />
          <div className="dig-panel mole-card">
            <div className="dig-layers" role="tablist" aria-label="Burrow layers">
              {TUNNEL_LAYERS.map((layer) => (
                <button
                  key={layer.id}
                  type="button"
                  role="tab"
                  aria-selected={layer.id === active}
                  className={layer.id === active ? "is-active" : ""}
                  onClick={() => setActive(layer.id)}
                >
                  <span>{layer.depth}</span>
                  {layer.label}
                </button>
              ))}
            </div>
            <div className="dig-progress" aria-hidden="true">
              <span style={{ width: `${progress * 100}%` }} />
            </div>
            <h3>{copy.title}</h3>
            <p>{copy.body}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
