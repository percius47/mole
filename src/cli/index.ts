#!/usr/bin/env node
import { cac } from "cac";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import open from "open";
import { applyInstrumentation, previewInstrumentation, undoInstrumentation } from "../agent/patcher.js";
import { scanRepo } from "../agent/scanner.js";
import { loadServerConfig, normalizeEnvironment } from "../shared/config.js";
import { MoleDb } from "../server/db.js";
import { startMoleServer } from "../server/app.js";
import { emitTestTraces } from "../server/test-trace.js";

const cli = cac("mole");

cli
  .command("start", "Start Mole OTLP server + dashboard")
  .option("--host <host>", "Bind host", { default: undefined })
  .option("--port <port>", "Bind port", { default: undefined })
  .option("--db <path>", "SQLite database path", { default: undefined })
  .option("--no-open", "Do not open the browser")
  .action(async (opts: {
    host?: string;
    port?: string | number;
    db?: string;
    open?: boolean;
  }) => {
    const config = loadServerConfig({
      host: opts.host,
      port: opts.port != null ? Number(opts.port) : undefined,
      dbPath: opts.db,
      openBrowser: opts.open !== false,
    });
    const server = await startMoleServer(config);
    console.log(`Mole digging at ${server.url}`);
    console.log(`  OTLP ingest: POST ${server.url}/v1/traces`);
    console.log(`  MCP:         POST ${server.url}/mcp  (or: mole mcp)`);
    console.log(`  Dashboard:   ${server.url}`);
    console.log(`  DB:          ${config.dbPath}`);
    if (config.apiKey) console.log(`  Auth:        MOLE_API_KEY required`);
    if (config.openBrowser) {
      try {
        await open(server.url);
      } catch {
        /* ignore */
      }
    }
  });

cli
  .command("scan [path]", "Scan a repo for LLM/agent SDKs and call sites")
  .action((repoPath = ".") => {
    const profile = scanRepo(repoPath);
    console.log(JSON.stringify(profile, null, 2));
  });

cli
  .command("init [path]", "Propose (or apply) Mole tracing bootstrap")
  .option("--apply", "Apply the patch after preview")
  .option("--force", "Allow overwriting dirty git files")
  .option("--mode <mode>", "Tracing mode: auto | selective", { default: "auto" })
  .action((
    repoPath = ".",
    opts: { apply?: boolean; force?: boolean; mode?: string }
  ) => {
    const mode = opts.mode === "selective" ? "selective" : "auto";
    const preview = previewInstrumentation(repoPath, { mode });
    console.log(`Scanned ${preview.profile.scannedFiles} files`);
    console.log(`Mode: ${mode}`);
    console.log(
      `SDKs: ${preview.profile.sdks.map((s) => `${s.name}(${s.ecosystem})`).join(", ") || "(none)"}`
    );
    console.log("\n--- unified diff ---\n");
    console.log(preview.unifiedDiff || "(empty)");
    console.log("\n--- install ---\n");
    console.log(preview.patch.installCommand);
    console.log("\n--- .env snippet ---\n");
    console.log(preview.patch.envSnippet);
    if (preview.dirtyFiles.length) {
      console.log(`\nDirty files: ${preview.dirtyFiles.join(", ")}`);
    }
    if (!opts.apply) {
      console.log("\nDry-run only. Re-run with --apply to write files.");
      return;
    }
    const applied = applyInstrumentation(repoPath, { force: opts.force, mode });
    // Patch history lives under the target repo, not process.cwd().
    const dbPath = path.join(applied.repoPath, ".mole", "agent.db");
    const db = new MoleDb(dbPath);
    db.saveRepoScan({
      repoPath: applied.repoPath,
      detected: applied.profile,
      status: "applied",
      patch: applied,
    });
    db.close();
    console.log(`\nApplied ${applied.files.length} file(s). Use \`mole undo ${repoPath}\` to revert.`);
  });

cli
  .command("undo [path]", "Revert the last mole init patch")
  .action((repoPath = ".") => {
    const abs = path.resolve(repoPath);
    const moleDir = path.join(abs, ".mole");
    const dbPath = path.join(moleDir, "agent.db");
    if (!fs.existsSync(dbPath)) {
      console.error(`No mole agent DB found (${dbPath}). Nothing to undo.`);
      process.exitCode = 1;
      return;
    }
    const db = new MoleDb(dbPath);
    const scan = db.getLatestRepoScan(abs);
    if (!scan?.patch_json) {
      console.error("No applied patch recorded for this path.");
      db.close();
      process.exitCode = 1;
      return;
    }
    const patch = JSON.parse(scan.patch_json) as {
      files: Array<{ path: string; previous: string | null; next: string }>;
    };
    undoInstrumentation(abs, patch);
    db.close();
    // Remove untracked .mole/ so git status is clean after a full undo.
    try {
      fs.rmSync(moleDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    console.log(`Reverted patch for ${abs}`);
  });

cli
  .command("test", "Emit a realistic multi-span agent trace")
  .option("--env <env>", "Environment tag: prod|staging|dev")
  .option("--endpoint <url>", "OTLP endpoint", { default: "http://127.0.0.1:4318" })
  .option("--local-db <path>", "Ingest directly into a local DB instead of HTTP")
  .action(async (opts: { env?: string; endpoint?: string; localDb?: string }) => {
    if (opts.localDb) {
      const db = new MoleDb(opts.localDb);
      const result = await emitTestTraces({
        db,
        environment: opts.env ? normalizeEnvironment(opts.env) : undefined,
        multiEnv: !opts.env,
      });
      db.close();
      console.log(
        `Ingested ${result.spanCount} spans across ${result.environments.join(", ")} (traces: ${result.traceIds.join(", ")})`
      );
      return;
    }
    try {
      const result = await emitTestTraces({
        endpoint: opts.endpoint,
        apiKey: process.env.MOLE_API_KEY ?? null,
        environment: opts.env ? normalizeEnvironment(opts.env) : undefined,
        multiEnv: !opts.env,
      });
      console.log(
        `Emitted ${result.spanCount} spans to ${opts.endpoint} across ${result.environments.join(", ")}`
      );
      console.log(`Trace IDs: ${result.traceIds.join(", ")}`);
    } catch (err) {
      console.error(String(err));
      console.error("Is Mole running? Try: mole start --no-open");
      process.exitCode = 1;
    }
  });

cli
  .command("mcp", "Start Mole MCP server over stdio (JSON-RPC 2.0)")
  .option("--db <path>", "SQLite database path")
  .action(async (opts: { db?: string }) => {
    const { runMcpStdio } = await import("../mcp/stdio.js");
    const dbPath = opts.db ?? path.join(process.cwd(), ".mole", "traces.db");
    const db = new MoleDb(dbPath);
    const onExit = () => {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      process.exit(0);
    };
    process.once("SIGINT", onExit);
    process.once("SIGTERM", onExit);
    await runMcpStdio(db);
    db.close();
  });

cli
  .command("trigger <action>", "Manage triggers: list | add | run")
  .option("--name <name>", "Trigger name (add)")
  .option("--match <json>", "Match JSON (add)")
  .option("--action-type <type>", "Action type (add)", { default: "notify_ui" })
  .option("--cooldown <sec>", "Cooldown seconds (add)", { default: "60" })
  .option("--id <id>", "Trigger id (run)")
  .option("--db <path>", "DB path")
  .action(
    (
      action: string,
      opts: {
        name?: string;
        match?: string;
        actionType?: string;
        cooldown?: string;
        id?: string;
        db?: string;
      }
    ) => {
      const dbPath = opts.db ?? path.join(process.cwd(), ".mole", "traces.db");
      const db = new MoleDb(dbPath);
      if (action === "list") {
        console.log(JSON.stringify(db.listTriggers(), null, 2));
      } else if (action === "add") {
        if (!opts.name || !opts.match) {
          console.error("mole trigger add requires --name and --match '{...}'");
          process.exitCode = 1;
        } else {
          const row = db.createTrigger({
            name: opts.name,
            match: JSON.parse(opts.match),
            actionType: opts.actionType ?? "notify_ui",
            cooldownSec: Number(opts.cooldown ?? 60),
          });
          console.log(JSON.stringify(row, null, 2));
        }
      } else if (action === "run") {
        if (!opts.id) {
          console.error("mole trigger run requires --id");
          process.exitCode = 1;
        } else {
          const trg = db.getTrigger(opts.id);
          if (!trg) {
            console.error("trigger not found");
            process.exitCode = 1;
          } else {
            const run = db.addTriggerRun({
              triggerId: trg.id,
              status: "ok",
              output: { manual: true, via: "cli" },
            });
            console.log(JSON.stringify({ trigger: trg, run }, null, 2));
          }
        }
      } else {
        console.error("Unknown action. Use list | add | run");
        process.exitCode = 1;
      }
      db.close();
    }
  );

cli.help();
cli.version("1.0.0");

const args = process.argv.slice(2);
if (args.length === 0) {
  cli.outputHelp();
  process.exit(0);
}
cli.parse();

// Ensure shebang entry resolves when executed via node dist/cli/index.js
void fileURLToPath;
