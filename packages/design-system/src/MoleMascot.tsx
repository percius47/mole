import type { CSSProperties } from "react";

export interface MoleMascotProps {
  size?: number;
  className?: string;
  title?: string;
  glowing?: boolean;
}

/** Charming geometric mole with a tiny miner headlamp. */
export function MoleMascot({
  size = 220,
  className,
  title = "Mole, the underground tracing mascot",
  glowing = true,
}: MoleMascotProps) {
  const style: CSSProperties = { width: size, height: size };

  return (
    <svg
      className={className}
      style={style}
      viewBox="0 0 240 240"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <ellipse cx="120" cy="214" rx="62" ry="10" fill="#140f0d" opacity="0.45" />

      {/* body */}
      <ellipse cx="118" cy="148" rx="62" ry="54" fill="#3b2d26" />
      <ellipse cx="118" cy="156" rx="46" ry="40" fill="#4a372e" />
      <ellipse cx="118" cy="164" rx="28" ry="24" fill="#efe4d2" />

      {/* paws */}
      <ellipse cx="62" cy="168" rx="18" ry="12" fill="#2c211c" transform="rotate(-18 62 168)" />
      <ellipse cx="176" cy="170" rx="18" ry="12" fill="#2c211c" transform="rotate(16 176 170)" />
      <path d="M48 170 l-8 10 M56 172 l-4 12 M66 174 l2 12" stroke="#efe4d2" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M190 172 l8 10 M182 174 l4 12 M172 176 l-1 12" stroke="#efe4d2" strokeWidth="2.2" strokeLinecap="round" />

      {/* head */}
      <circle cx="120" cy="96" r="46" fill="#46342c" />
      <ellipse cx="120" cy="108" rx="28" ry="22" fill="#5a4338" />

      {/* ears */}
      <ellipse cx="82" cy="74" rx="12" ry="14" fill="#3b2d26" />
      <ellipse cx="158" cy="74" rx="12" ry="14" fill="#3b2d26" />
      <ellipse cx="82" cy="76" rx="6" ry="7" fill="#d96b43" opacity="0.55" />
      <ellipse cx="158" cy="76" rx="6" ry="7" fill="#d96b43" opacity="0.55" />

      {/* snout */}
      <ellipse cx="120" cy="112" rx="22" ry="16" fill="#c9a58a" />
      <ellipse cx="120" cy="108" rx="8" ry="6" fill="#1c1613" />
      <path d="M112 118 q8 8 16 0" fill="none" stroke="#1c1613" strokeWidth="1.8" strokeLinecap="round" />

      {/* eyes */}
      <circle cx="100" cy="90" r="5.2" fill="#1c1613" />
      <circle cx="140" cy="90" r="5.2" fill="#1c1613" />
      <circle cx="101.6" cy="88.4" r="1.6" fill="#f6efe4" />
      <circle cx="141.6" cy="88.4" r="1.6" fill="#f6efe4" />

      {/* whiskers */}
      <path d="M92 108 H70 M94 114 H72 M148 108 H170 M146 114 H168" stroke="#efe4d2" strokeWidth="1.4" strokeLinecap="round" opacity="0.7" />

      {/* miner helmet */}
      <path d="M78 78 Q120 38 162 78 L154 86 Q120 58 86 86 Z" fill="#e89b3c" />
      <rect x="84" y="76" width="72" height="10" rx="4" fill="#c9842c" />
      <rect x="112" y="52" width="16" height="14" rx="3" fill="#d96b43" />

      {/* headlamp */}
      <g className={glowing ? "mole-mascot-lamp" : undefined}>
        <circle cx="120" cy="70" r="9" fill="#f5b74c" />
        <circle cx="120" cy="70" r="4.5" fill="#fff4d2" />
        {glowing ? (
          <path d="M120 78 L96 150 L144 150 Z" fill="#f5b74c" opacity="0.18" />
        ) : null}
      </g>
    </svg>
  );
}
