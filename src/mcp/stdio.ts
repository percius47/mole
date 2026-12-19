import readline from "node:readline";
import type { MoleDb } from "../server/db.js";
import { handleMcpRequest, type JsonRpcRequest } from "./protocol.js";

/** Run MCP JSON-RPC over stdin/stdout (one message per line). */
export async function runMcpStdio(db: MoleDb): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });

  const write = (msg: unknown) => {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
  };

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let req: JsonRpcRequest;
    try {
      req = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      write({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
      continue;
    }

    // Notifications (no id) — process but only reply when id is present
    const hasId = Object.prototype.hasOwnProperty.call(req, "id");
    const res = handleMcpRequest(db, req);
    if (hasId) write(res);
  }
}
