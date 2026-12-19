import type { EnvFilter } from "../types";

const ENVS: EnvFilter[] = ["all", "prod", "staging", "dev"];

export function EnvPills(props: { value: EnvFilter; onChange: (v: EnvFilter) => void }) {
  return (
    <div className="pills" role="tablist" aria-label="Environment">
      {ENVS.map((env) => (
        <button
          key={env}
          className={`pill env-${env} ${props.value === env ? "active" : ""}`}
          onClick={() => props.onChange(env)}
        >
          {env === "all" ? "All" : env}
        </button>
      ))}
    </div>
  );
}
