import type { MoleDb } from "../server/db.js";
import { callMcpTool, MCP_TOOLS } from "./tools.js";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const MCP_SERVER_INFO = {
  name: "mole",
  version: "1.1.1",
};

type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

function ok(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function err(id: JsonRpcId, code: number, message: string, data?: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message, data } };
}

export function handleMcpRequest(db: MoleDb, req: JsonRpcRequest): JsonRpcResponse {
  const id = req.id ?? null;
  const method = req.method ?? "";
  const params = (req.params ?? {}) as Record<string, unknown>;

  try {
    switch (method) {
      case "initialize":
        return ok(id, {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: MCP_SERVER_INFO,
        });
      case "notifications/initialized":
      case "initialized":
        return ok(id, {});
      case "ping":
        return ok(id, {});
      case "tools/list":
        return ok(id, {
          tools: MCP_TOOLS.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        });
      case "tools/call": {
        const name = String(params.name ?? "");
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        if (!name) return err(id, -32602, "Missing tool name");
        const result = callMcpTool(db, name, args);
        return ok(id, {
          // Compact JSON — no wasteful 2-space indentation bloat for agents.
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result,
          isError: false,
        });
      }
      default:
        return err(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    return err(id, -32000, e instanceof Error ? e.message : String(e));
  }
}

export async function handleMcpBody(db: MoleDb, body: unknown): Promise<unknown> {
  if (Array.isArray(body)) {
    return body.map((item) => handleMcpRequest(db, item as JsonRpcRequest));
  }
  return handleMcpRequest(db, (body ?? {}) as JsonRpcRequest);
}
