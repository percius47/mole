import { SPAN_KINDS, type SpanKind } from "../types";

export function KindPills(props: {
  kind: SpanKind | null;
  errorOnly: boolean;
  onKind: (k: SpanKind | null) => void;
  onErrorOnly: (v: boolean) => void;
}) {
  return (
    <div className="pills wrap" aria-label="Span kind">
      <button
        className={`pill ${props.kind == null ? "active" : ""}`}
        onClick={() => props.onKind(null)}
      >
        any kind
      </button>
      {SPAN_KINDS.map((k) => (
        <button
          key={k}
          className={`pill kind-${k} ${props.kind === k ? "active" : ""}`}
          onClick={() => props.onKind(props.kind === k ? null : k)}
        >
          {k}
        </button>
      ))}
      <button
        className={`pill error ${props.errorOnly ? "active" : ""}`}
        onClick={() => props.onErrorOnly(!props.errorOnly)}
      >
        error-only
      </button>
    </div>
  );
}
