import { useMemo } from "react";
import { CopyButton } from "./CopyButton";

const REDACTED_RE = /(\[REDACTED:[^\]]+\])/g;

function prettyMaybeJson(raw: string): string {
  const t = raw.trim();
  if (
    (t.startsWith("{") && t.endsWith("}")) ||
    (t.startsWith("[") && t.endsWith("]"))
  ) {
    try {
      return JSON.stringify(JSON.parse(t), null, 2);
    } catch {
      return raw;
    }
  }
  return raw;
}

/** Render payload text with pretty JSON + amber/red `[REDACTED:…]` pills. */
export function PayloadView(props: {
  content: string;
  showCopy?: boolean;
  className?: string;
}) {
  const pretty = useMemo(() => prettyMaybeJson(props.content ?? ""), [props.content]);
  const parts = useMemo(() => pretty.split(REDACTED_RE), [pretty]);

  return (
    <div className="payload-view">
      {props.showCopy !== false && (
        <div className="payload-view-actions">
          <CopyButton text={pretty} />
        </div>
      )}
      <pre className={props.className ?? "io-pre payload-pre"}>
        {parts.map((part, i) =>
          part.startsWith("[REDACTED:") && part.endsWith("]") ? (
            <span key={i} className="redacted-pill">
              {part}
            </span>
          ) : (
            <span key={i}>{part}</span>
          )
        )}
      </pre>
    </div>
  );
}
