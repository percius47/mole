import type { CSSProperties } from "react";
import "./mole-character.css";

export type MoleCharacterState = "idle" | "digging" | "scanning" | "found";

export interface MoleCharacterProps {
  state?: MoleCharacterState;
  size?: number;
  className?: string;
  title?: string;
}

/** Studio-grade 4-pose mole mascot — charcoal body, sage headlamp, terracotta mound. */
export function MoleCharacter({
  state = "idle",
  size = 220,
  className,
  title = "Mole",
}: MoleCharacterProps) {
  const style: CSSProperties = {
    width: size,
    height: size,
    ["--mole-char-size" as string]: `${size}px`,
  };

  return (
    <div
      className={`mole-character mole-character--${state}${className ? ` ${className}` : ""}`}
      style={style}
      role="img"
      aria-label={`${title} (${state})`}
    >
      <svg viewBox="0 0 240 240" className="mole-character__svg" aria-hidden>
        <defs>
          <radialGradient id="moleLampGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#FFF4D2" stopOpacity="0.95" />
            <stop offset="55%" stopColor="#F2A65A" stopOpacity="0.75" />
            <stop offset="100%" stopColor="#F2A65A" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="moleSoil" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#D46A4C" />
            <stop offset="100%" stopColor="#B85D3B" />
          </linearGradient>
        </defs>

        {/* soil mound */}
        <ellipse className="mole-character__mound" cx="120" cy="198" rx="78" ry="22" fill="url(#moleSoil)" />
        <ellipse cx="120" cy="204" rx="58" ry="10" fill="#8F452C" opacity="0.45" />

        {/* dirt clumps (digging) */}
        <g className="mole-character__dirt">
          <circle className="mole-character__clump mole-character__clump--1" cx="72" cy="170" r="5" fill="#D46A4C" />
          <circle className="mole-character__clump mole-character__clump--2" cx="168" cy="168" r="4.5" fill="#B85D3B" />
          <circle className="mole-character__clump mole-character__clump--3" cx="96" cy="150" r="3.5" fill="#E07A55" />
          <circle className="mole-character__clump mole-character__clump--4" cx="148" cy="148" r="4" fill="#D46A4C" />
        </g>

        {/* body group */}
        <g className="mole-character__body">
          <ellipse cx="120" cy="150" rx="48" ry="40" fill="#262A32" />
          <ellipse cx="120" cy="158" rx="34" ry="28" fill="#323744" />

          {/* paws */}
          <g className="mole-character__paw mole-character__paw--left">
            <ellipse cx="74" cy="168" rx="16" ry="11" fill="#E8A598" transform="rotate(-16 74 168)" />
            <path d="M62 168 l-6 8 M70 170 l-2 9 M78 172 l3 8" stroke="#C47E72" strokeWidth="2" strokeLinecap="round" fill="none" />
          </g>
          <g className="mole-character__paw mole-character__paw--right">
            <ellipse cx="166" cy="168" rx="16" ry="11" fill="#E8A598" transform="rotate(16 166 168)" />
            <path d="M178 168 l6 8 M170 170 l2 9 M162 172 l-3 8" stroke="#C47E72" strokeWidth="2" strokeLinecap="round" fill="none" />
          </g>

          {/* head */}
          <g className="mole-character__head">
            <circle cx="120" cy="104" r="42" fill="#262A32" />
            <ellipse cx="120" cy="112" rx="26" ry="20" fill="#323744" />

            {/* ears */}
            <ellipse cx="86" cy="82" rx="11" ry="13" fill="#1E2229" />
            <ellipse cx="154" cy="82" rx="11" ry="13" fill="#1E2229" />
            <ellipse cx="86" cy="84" rx="5" ry="6" fill="#E8A598" opacity="0.55" />
            <ellipse cx="154" cy="84" rx="5" ry="6" fill="#E8A598" opacity="0.55" />

            {/* snout / nose */}
            <ellipse cx="120" cy="118" rx="20" ry="14" fill="#E8A598" />
            <ellipse cx="120" cy="112" rx="7" ry="5.5" fill="#2A1F1C" />
            <path d="M112 124 q8 7 16 0" fill="none" stroke="#2A1F1C" strokeWidth="1.6" strokeLinecap="round" />

            {/* eyes */}
            <g className="mole-character__eyes">
              <ellipse className="mole-character__eye" cx="102" cy="96" rx="5" ry="5.2" fill="#0E1014" />
              <ellipse className="mole-character__eye" cx="138" cy="96" rx="5" ry="5.2" fill="#0E1014" />
              <circle cx="103.5" cy="94.5" r="1.5" fill="#F4F1EC" />
              <circle cx="139.5" cy="94.5" r="1.5" fill="#F4F1EC" />
            </g>

            {/* whiskers */}
            <g className="mole-character__whiskers">
              <path d="M96 114 H74 M98 120 H76" stroke="#C8CDD6" strokeWidth="1.3" strokeLinecap="round" opacity="0.7" />
              <path d="M144 114 H166 M142 120 H164" stroke="#C8CDD6" strokeWidth="1.3" strokeLinecap="round" opacity="0.7" />
            </g>

            {/* sage headlamp band */}
            <path d="M82 84 Q120 48 158 84 L150 92 Q120 66 90 92 Z" fill="#6B8E78" />
            <rect x="88" y="82" width="64" height="9" rx="4" fill="#5A7A66" />
            <rect x="112" y="58" width="16" height="14" rx="3" fill="#4E6B58" />

            {/* lamp lens + cone */}
            <g className="mole-character__lamp">
              <circle cx="120" cy="74" r="18" fill="url(#moleLampGlow)" className="mole-character__lamp-halo" />
              <circle cx="120" cy="74" r="8.5" fill="#F2A65A" />
              <circle cx="120" cy="74" r="4" fill="#FFF4D2" />
              <path
                className="mole-character__cone"
                d="M120 82 L78 168 L162 168 Z"
                fill="#F2A65A"
                opacity="0.16"
              />
              {/* found rays */}
              <g className="mole-character__rays">
                <path d="M120 54 L116 34" stroke="#F2A65A" strokeWidth="2" strokeLinecap="round" />
                <path d="M136 60 L152 42" stroke="#F2A65A" strokeWidth="2" strokeLinecap="round" />
                <path d="M104 60 L88 42" stroke="#F2A65A" strokeWidth="2" strokeLinecap="round" />
              </g>
            </g>
          </g>
        </g>
      </svg>
    </div>
  );
}
