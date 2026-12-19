/** Burrow underground theme tokens for Mole dashboards and marketing. */
export const burrow = {
  color: {
    espresso: "#1C1613",
    espressoDeep: "#120E0C",
    soil: "#2A221C",
    soilRaised: "#352C24",
    loam: "#3F342B",
    bark: "#5A4A3C",
    amber: "#E89B3C",
    amberSoft: "#F0B86A",
    parchment: "#F6EFE4",
    parchmentMuted: "#C9BBA8",
    moss: "#4F9A6A",
    rust: "#D94E4E",
    ink: "#1C1613",
  },
  font: {
    display: '"Fraunces", "Iowan Old Style", Georgia, serif',
    sans: '"Plus Jakarta Sans", "Segoe UI", system-ui, sans-serif',
    mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  },
  radius: {
    sm: "6px",
    md: "10px",
    lg: "16px",
    pill: "999px",
  },
  shadow: {
    burrow: "0 18px 40px rgba(8, 6, 5, 0.45)",
  },
  space: {
    1: "4px",
    2: "8px",
    3: "12px",
    4: "16px",
    5: "24px",
    6: "32px",
  },
} as const;

export type BurrowTokens = typeof burrow;

export const spanKindColor: Record<string, string> = {
  agent: burrow.color.amber,
  llm: "#7EB6FF",
  tool: burrow.color.moss,
  retriever: "#C4A1FF",
  chain: burrow.color.amberSoft,
  internal: burrow.color.parchmentMuted,
};
