import path from "node:path";
import type { ServerConfig } from "./types.js";

function envStr(key: string, fallback?: string): string | undefined {
  const v = process.env[key];
  if (v == null || v === "") return fallback;
  return v;
}

function envInt(key: string, fallback: number): number {
  const v = process.env[key];
  if (v == null || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function loadServerConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const retentionRaw = envStr("MOLE_RETENTION_DAYS");
  const retentionDays =
    retentionRaw == null || retentionRaw === ""
      ? null
      : Number.isFinite(Number(retentionRaw))
        ? Number(retentionRaw)
        : null;

  return {
    host: overrides.host ?? envStr("MOLE_HOST", "127.0.0.1")!,
    port: overrides.port ?? envInt("MOLE_PORT", 4318),
    dbPath:
      overrides.dbPath ??
      envStr("MOLE_DB_PATH", path.join(process.cwd(), ".mole", "traces.db"))!,
    retentionDays:
      overrides.retentionDays !== undefined ? overrides.retentionDays : retentionDays,
    maxDbMb: overrides.maxDbMb ?? envInt("MOLE_MAX_DB_MB", 250),
    corsOrigin: overrides.corsOrigin ?? envStr("MOLE_CORS_ORIGIN") ?? null,
    apiKey: overrides.apiKey ?? envStr("MOLE_API_KEY") ?? null,
    uiDir: overrides.uiDir ?? envStr("MOLE_UI_DIR") ?? null,
    openBrowser: overrides.openBrowser ?? true,
  };
}

/**
 * Resolve DB path for `mole mcp`:
 * `--db` > `MOLE_DB_PATH` > `<cwd>/.mole/traces.db`
 */
export function resolveMcpDbPath(
  opts: { db?: string } = {},
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd()
): string {
  if (opts.db) return path.resolve(opts.db);
  if (env.MOLE_DB_PATH) return path.resolve(env.MOLE_DB_PATH);
  return path.join(cwd, ".mole", "traces.db");
}

export const KNOWN_ENVIRONMENTS = ["prod", "staging", "dev"] as const;

export function normalizeEnvironment(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "dev";
  const v = raw.trim().toLowerCase();
  if (v === "production" || v === "prod") return "prod";
  if (v === "stage" || v === "staging" || v === "stg") return "staging";
  if (v === "development" || v === "dev" || v === "local") return "dev";
  return v.slice(0, 64);
}
