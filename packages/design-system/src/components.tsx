import { useState, type ButtonHTMLAttributes, type ReactNode } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  children: ReactNode;
}

export function Button({
  variant = "primary",
  className = "",
  children,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button type={type} className={`mole-btn mole-btn-${variant} ${className}`.trim()} {...rest}>
      {children}
    </button>
  );
}

export interface TerminalPillProps {
  command: string;
  className?: string;
  label?: string;
}

export function TerminalPill({ command, className = "", label }: TerminalPillProps) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button
      type="button"
      className={`mole-term-pill ${className}`.trim()}
      onClick={copy}
      aria-label={label ?? `Copy ${command}`}
    >
      <span className="mole-term-prompt" aria-hidden="true">
        $
      </span>
      <code>{command}</code>
      <span className="mole-term-copy">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

export type EnvName = "prod" | "staging" | "dev";

export function EnvPill({ env }: { env: EnvName | string }) {
  const key = env.toLowerCase();
  return <span className={`mole-env-pill mole-env-${key}`}>{env}</span>;
}

export type KindName = "llm" | "tool" | "agent" | "chain" | "retriever" | "internal" | "err";

export function KindBadge({ kind, error }: { kind: KindName | string; error?: boolean }) {
  const label = error ? "ERR" : kind.toUpperCase();
  const cls = error ? "err" : kind.toLowerCase();
  return <span className={`mole-kind-badge mole-kind-${cls}`}>{label}</span>;
}

export interface SectionHeadingProps {
  eyebrow?: string;
  title: string;
  children?: ReactNode;
  align?: "left" | "center";
}

export function SectionHeading({
  eyebrow,
  title,
  children,
  align = "left",
}: SectionHeadingProps) {
  return (
    <header className={`mole-section-heading mole-section-${align}`}>
      {eyebrow ? <p className="mole-kicker">{eyebrow}</p> : null}
      <h2>{title}</h2>
      {children ? <div className="mole-section-body">{children}</div> : null}
    </header>
  );
}
