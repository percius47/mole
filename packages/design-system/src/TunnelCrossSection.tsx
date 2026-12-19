import type { CSSProperties } from "react";

export type TunnelLayerId =
  | "app"
  | "init"
  | "otlp"
  | "waterfall"
  | "insights";

export interface TunnelLayer {
  id: TunnelLayerId;
  label: string;
  depth: string;
}

export const TUNNEL_LAYERS: TunnelLayer[] = [
  { id: "app", label: "Your App", depth: "Surface" },
  { id: "init", label: "mole init", depth: "Topsoil" },
  { id: "otlp", label: "OTLP Tunnel", depth: "Clay" },
  { id: "waterfall", label: "Live Trace Waterfall", depth: "Bedrock" },
  { id: "insights", label: "Underground Insights", depth: "Deep burrow" },
];

export interface TunnelCrossSectionProps {
  activeLayer?: TunnelLayerId;
  progress?: number;
  className?: string;
  onSelect?: (id: TunnelLayerId) => void;
}

const LAYER_Y: Record<TunnelLayerId, number> = {
  app: 46,
  init: 118,
  otlp: 190,
  waterfall: 262,
  insights: 334,
};

/** Layered soil / tunnel motif used on the landing page. */
export function TunnelCrossSection({
  activeLayer = "app",
  progress = 0.2,
  className,
  onSelect,
}: TunnelCrossSectionProps) {
  const moleY = LAYER_Y[activeLayer];
  const dig = Math.max(0.08, Math.min(1, progress));

  return (
    <svg
      className={className}
      viewBox="0 0 640 400"
      role="img"
      aria-label="Subterranean cross-section of a Mole burrow"
    >
      <rect width="640" height="400" fill="#1c1613" />
      <rect y="0" width="640" height="72" fill="#3d4a32" />
      <path d="M0 72 Q80 58 160 72 T320 70 T480 74 T640 68 V86 H0 Z" fill="#4f9a6a" opacity="0.55" />
      <rect y="80" width="640" height="70" fill="#342a24" />
      <rect y="150" width="640" height="70" fill="#2c231e" />
      <rect y="220" width="640" height="80" fill="#271f1b" />
      <rect y="300" width="640" height="100" fill="#1c1613" />

      {/* speckle */}
      {Array.from({ length: 28 }, (_, i) => (
        <circle
          key={i}
          cx={18 + ((i * 73) % 610)}
          cy={96 + ((i * 41) % 280)}
          r={i % 4 === 0 ? 2.4 : 1.4}
          fill="#efe4d2"
          opacity="0.08"
        />
      ))}

      {/* main shaft */}
      <path
        d="M312 40 C318 120, 300 180, 322 250 C336 300, 310 340, 328 378"
        fill="none"
        stroke="#140f0d"
        strokeWidth="46"
        strokeLinecap="round"
      />
      <path
        className="mole-tunnel-dig"
        d="M312 40 C318 120, 300 180, 322 250 C336 300, 310 340, 328 378"
        fill="none"
        stroke="#f5b74c"
        strokeWidth="3"
        strokeLinecap="round"
        strokeDasharray="420"
        strokeDashoffset={420 - 420 * dig}
        opacity="0.85"
      />

      {/* side tunnels — chambers sit clear of left layer pills */}
      <path d="M322 190 H500 Q528 190 528 214 V236" fill="none" stroke="#140f0d" strokeWidth="28" strokeLinecap="round" />
      <path d="M318 262 H210 Q182 262 182 286 V308" fill="none" stroke="#140f0d" strokeWidth="28" strokeLinecap="round" />
      <path d="M328 334 H520" fill="none" stroke="#140f0d" strokeWidth="28" strokeLinecap="round" />

      {/* chambers — right-biased so TOOL never overlaps Live Trace Waterfall pill */}
      <Chamber x={528} y={214} label="LLM" active={activeLayer === "otlp" || activeLayer === "waterfall"} />
      <Chamber x={182} y={300} label="TOOL" active={activeLayer === "waterfall"} />
      <Chamber x={520} y={334} label="AGENT" active={activeLayer === "insights"} />

      {/* layer hit targets — left column, fixed width so labels stay clear of tunnels */}
      {TUNNEL_LAYERS.map((layer) => {
        const y = LAYER_Y[layer.id];
        const active = layer.id === activeLayer;
        return (
          <g
            key={layer.id}
            onClick={onSelect ? () => onSelect(layer.id) : undefined}
            style={{ cursor: onSelect ? "pointer" : "default" } as CSSProperties}
          >
            <rect x="12" y={y - 20} width="148" height="34" rx="10" fill={active ? "#342a24" : "rgba(20,15,13,0.55)"} stroke={active ? "#e89b3c" : "rgba(246,239,228,0.12)"} />
            <text x="24" y={y + 2} fill={active ? "#f5b74c" : "#efe4d2"} fontFamily="Plus Jakarta Sans, sans-serif" fontSize="12" fontWeight="600">
              {layer.label}
            </text>
          </g>
        );
      })}

      {/* mole marker */}
      <g transform={`translate(292 ${moleY - 28})`} className="mole-tunnel-mole">
        <ellipse cx="28" cy="36" rx="20" ry="16" fill="#46342c" />
        <circle cx="28" cy="20" r="14" fill="#3b2d26" />
        <path d="M16 14 Q28 2 40 14 L37 18 Q28 10 19 18 Z" fill="#e89b3c" />
        <circle className="mole-mascot-lamp" cx="28" cy="12" r="3.4" fill="#f5b74c" />
        <circle cx="24" cy="19" r="1.6" fill="#1c1613" />
        <circle cx="32" cy="19" r="1.6" fill="#1c1613" />
      </g>
    </svg>
  );
}

function Chamber({
  x,
  y,
  label,
  active,
}: {
  x: number;
  y: number;
  label: string;
  active: boolean;
}) {
  return (
    <g>
      <ellipse cx={x} cy={y} rx="42" ry="24" fill="#140f0d" />
      <text
        x={x}
        y={y + 4}
        textAnchor="middle"
        fill={active ? "#f5b74c" : "#f6efe4"}
        fontFamily="JetBrains Mono, monospace"
        fontSize="12"
        fontWeight="600"
        opacity={active ? 1 : 0.92}
      >
        {label}
      </text>
    </g>
  );
}
