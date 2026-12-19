import type { CSSProperties } from "react";

export interface MoleIconProps {
  size?: number;
  className?: string;
  title?: string;
}

/** Crisp mole head + sage headlamp mark for sidebar / favicon use. */
export function MoleIcon({
  size = 32,
  className,
  title = "Mole",
}: MoleIconProps) {
  const style: CSSProperties = { width: size, height: size, display: "block" };
  return (
    <svg
      className={className}
      style={style}
      viewBox="0 0 32 32"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <rect width="32" height="32" rx="8" fill="#1A1D24" />
      <circle cx="16" cy="18" r="9" fill="#262A32" />
      <ellipse cx="16" cy="21" rx="5.5" ry="4" fill="#E8A598" />
      <ellipse cx="16" cy="19.5" rx="2.2" ry="1.7" fill="#2A1F1C" />
      <circle cx="12.5" cy="16.5" r="1.35" fill="#0E1014" />
      <circle cx="19.5" cy="16.5" r="1.35" fill="#0E1014" />
      <path d="M8.5 13.5 Q16 6.5 23.5 13.5 L21.5 15.5 Q16 11 10.5 15.5 Z" fill="#6B8E78" />
      <circle cx="16" cy="11.5" r="2.6" fill="#F2A65A" />
      <circle cx="16" cy="11.5" r="1.1" fill="#FFF4D2" />
    </svg>
  );
}
