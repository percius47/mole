import { MoleIcon } from "@mole/design-system";
import type { ViewId } from "../types";

const NAV: Array<{ id: ViewId; label: string; hint: string }> = [
  { id: "traces", label: "Traces", hint: "01" },
  { id: "sessions", label: "Sessions", hint: "02" },
  { id: "analytics", label: "Analytics", hint: "03" },
  { id: "agent", label: "MCP & Triggers", hint: "04" },
  { id: "costs", label: "Cost Models", hint: "05" },
];

export function Sidebar(props: {
  collapsed: boolean;
  view: ViewId;
  onNavigate: (view: ViewId) => void;
  onToggle: () => void;
  live: boolean;
}) {
  return (
    <aside className={`sidebar ${props.collapsed ? "collapsed" : ""}`}>
      <div className="brand">
        <div className="brand-mark" aria-hidden>
          <MoleIcon size={36} title="" />
        </div>
        {!props.collapsed && (
          <div>
            <div className="brand-name">Mole</div>
            <div className="brand-sub">underground traces</div>
          </div>
        )}
      </div>
      <nav className="nav">
        {NAV.map((item) => (
          <button
            key={item.id}
            className={`nav-item ${props.view === item.id ? "active" : ""}`}
            onClick={() => props.onNavigate(item.id)}
            title={item.label}
          >
            <span className="nav-hint">{item.hint}</span>
            {!props.collapsed && <span>{item.label}</span>}
          </button>
        ))}
      </nav>
      <div className="sidebar-foot">
        <div className={`live-dot ${props.live ? "on" : ""}`} title={props.live ? "SSE live" : "SSE idle"} />
        {!props.collapsed && <span className="muted">{props.live ? "Listening" : "Offline"}</span>}
        <button className="icon-btn" onClick={props.onToggle} title="Collapse soil layers">
          {props.collapsed ? "›" : "‹"}
        </button>
      </div>
    </aside>
  );
}
