import { MoleCharacter } from "@mole/design-system";

export function EmptyState(props: {
  title: string;
  body: string;
  actionLabel?: string;
  onAction?: () => void;
  busy?: boolean;
}) {
  return (
    <div className="empty">
      <MoleCharacter state={props.busy ? "digging" : "idle"} size={140} />
      <div className="empty-kicker">nothing in this layer</div>
      <h2>{props.title}</h2>
      <p>{props.body}</p>
      <pre className="empty-cmd">mole test</pre>
      {props.onAction && (
        <button className="btn primary" disabled={props.busy} onClick={props.onAction}>
          {props.busy ? "Digging…" : props.actionLabel ?? "Emit a test trace"}
        </button>
      )}
    </div>
  );
}
