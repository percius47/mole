#!/usr/bin/env node
import { cac } from "cac";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import open from "open";
import {
  applyInstrumentation,
  discoverMoleBackups,
  ensureMoleGitignore,
  previewInstrumentation,
  readMoleBackup,
  UndoBlockedError,
  undoInstrumentation,
} from "../agent/patcher.js";
import { scanRepo } from "../agent/scanner.js";
import {
  buildTestAlertMessage,
  sendAlert,
} from "../agent/notifiers.js";
import {
  AlertsConfigError,
  loadAlertsConfig,
  writeExampleAlertsConfig,
} from "../shared/alerts-config.js";
import { loadServerConfig, normalizeEnvironment, resolveMcpDbPath } from "../shared/config.js";
import { MoleDb } from "../server/db.js";
import { MOLE_VERSION, startMoleServer } from "../server/app.js";
import { emitTestTraces } from "../server/test-trace.js";

const cli = cac("mole");

function printAlertsBootSummary(server: Awaited<ReturnType<typeof startMoleServer>>): void {
  const cfg = server.alertsConfig;
  if (!cfg) {
    console.log(`  Alerts:      (none — optional mole.alerts.json)`);
    return;
  }
  const channelNames = Object.keys(cfg.channels);
  console.log(
    `  Alerts:      ${cfg.sourcePath ?? "(in-memory)"} — ${channelNames.length} channel(s), ${cfg.monitors.length} monitor(s)`
  );
  if (channelNames.length) {
    console.log(
      `  Channels:    ${channelNames
        .map((n) => `${n}(${cfg.channels[n]!.type})`)
        .join(", ")}`
    );
  }
  if (cfg.monitors.length) {
    for (const m of cfg.monitors) {
      console.log(
        `  Monitor:     [${m.type}] ${m.id} — ${m.name} → ${m.channels.join(", ")}`
      );
    }
  }
  if (server.watchdog) {
    console.log(`  Watchdog:    running`);
  }
}

cli
  .command("start", "Start Mole OTLP server + dashboard")
  .option("--host <host>", "Bind host", { default: undefined })
  .option("--port <port>", "Bind port", { default: undefined })
  .option("--db <path>", "SQLite database path", { default: undefined })
  .option("--config <path>", "Alerts config path (mole.alerts.json)")
  .option("--no-open", "Do not open the browser")
  .action(async (opts: {
    host?: string;
    port?: string | number;
    db?: string;
    config?: string;
    open?: boolean;
  }) => {
    ensureMoleGitignore(process.cwd());
    const config = loadServerConfig({
      host: opts.host,
      port: opts.port != null ? Number(opts.port) : undefined,
      dbPath: opts.db,
      openBrowser: opts.open !== false,
    });
    const server = await startMoleServer(config, {
      alerts: { configPath: opts.config },
    });
    console.log(`Mole digging at ${server.url}`);
    console.log(`  OTLP ingest: POST ${server.url}/v1/traces`);
    console.log(`  MCP:         POST ${server.url}/mcp  (or: mole mcp)`);
    console.log(`  Dashboard:   ${server.url}`);
    console.log(`  DB:          ${config.dbPath}`);
    if (config.apiKey) console.log(`  Auth:        MOLE_API_KEY required`);
    printAlertsBootSummary(server);
    if (config.openBrowser) {
      try {
        await open(server.url);
      } catch {
        /* ignore */
      }
    }
  });

cli
  .command("watch", "Start Mole collector + autonomous watchdog")
  .option("--host <host>", "Bind host", { default: undefined })
  .option("--port <port>", "Bind port", { default: undefined })
  .option("--db <path>", "SQLite database path", { default: undefined })
  .option("--config <path>", "Alerts config path (mole.alerts.json)")
  .option("--no-open", "Do not open the browser")
  .action(async (opts: {
    host?: string;
    port?: string | number;
    db?: string;
    config?: string;
    open?: boolean;
  }) => {
    ensureMoleGitignore(process.cwd());
    const config = loadServerConfig({
      host: opts.host,
      port: opts.port != null ? Number(opts.port) : undefined,
      dbPath: opts.db,
      openBrowser: opts.open === true,
    });
    const server = await startMoleServer(config, {
      alerts: { configPath: opts.config },
      forceWatchdog: true,
    });
    console.log(`Mole watch at ${server.url}`);
    console.log(`  OTLP ingest: POST ${server.url}/v1/traces`);
    console.log(`  Dashboard:   ${server.url}`);
    console.log(`  DB:          ${config.dbPath}`);
    printAlertsBootSummary(server);
    if (!server.alertsConfig?.monitors.length) {
      console.log(
        `  Tip:        run \`mole alerts init\` then edit mole.alerts.json to add monitors`
      );
    }
  });

cli
  .command("alerts <action>", "Manage alerts: init | test")
  .option("--out <path>", "Output path for init", {
    default: "mole.alerts.example.json",
  })
  .option("--config <path>", "Alerts config path (test)")
  .option("--channel <name>", "Channel name or 'all' (test)", { default: "all" })
  .option("--dry-run", "Print redacted payloads without sending (test)")
  .option("--dryRun", "Print redacted payloads without sending (camelCase)")
  .action(async (
    action: string,
    opts: {
      out?: string;
      config?: string;
      channel?: string;
      dryRun?: boolean;
      "dry-run"?: boolean;
    }
  ) => {
    if (action === "init") {
      const out = opts.out ?? "mole.alerts.example.json";
      const abs = writeExampleAlertsConfig(out);
      console.log(`Wrote example alerts config → ${abs}`);
      console.log("Copy to mole.alerts.json and set ${ENV_VAR} secrets in your environment.");
      return;
    }
    if (action === "test") {
      try {
        const cfg = loadAlertsConfig({
          configPath: opts.config,
          required: true,
        });
        if (!cfg) {
          console.error("No alerts config loaded");
          process.exitCode = 1;
          return;
        }
        const dryRun = Boolean(opts.dryRun || opts["dry-run"]);
        const channelOpt = opts.channel ?? "all";
        const names =
          channelOpt === "all" ? Object.keys(cfg.channels) : [channelOpt];
        if (!names.length) {
          console.error("No channels configured");
          process.exitCode = 1;
          return;
        }
        console.log(
          `Testing ${names.length} channel(s)${dryRun ? " (dry-run)" : ""} from ${cfg.sourcePath ?? "config"}`
        );
        let failed = 0;
        for (const name of names) {
          const ch = cfg.channels[name];
          if (!ch) {
            console.log(`  ✗ ${name}: unknown channel`);
            failed++;
            continue;
          }
          const msg = buildTestAlertMessage(name, cfg.uiBaseUrl);
          const result = await sendAlert(name, ch, msg, { dryRun });
          if (result.ok) {
            console.log(
              `  ✓ ${name} (${ch.type})${dryRun ? " dry-run ok" : " sent"}`
            );
            if (dryRun && result.payload) {
              console.log(
                `    payload: ${JSON.stringify(result.payload).slice(0, 400)}`
              );
            }
          } else {
            console.log(`  ✗ ${name} (${ch.type}): ${result.error}`);
            failed++;
          }
        }
        if (failed) process.exitCode = 1;
      } catch (err) {
        if (err instanceof AlertsConfigError) {
          console.error(err.message);
        } else {
          console.error(String(err));
        }
        process.exitCode = 1;
      }
      return;
    }
    console.error("Unknown action. Use init | test");
    process.exitCode = 1;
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
  .option("--dry-run", "Preview only (alias of default without --apply)", {
    default: false,
  })
  .option("--dryRun", "Preview only (camelCase alias)", { default: false })
  .option("--force", "Allow overwriting dirty git files")
  .option("--mode <mode>", "Tracing mode: auto | selective", { default: "auto" })
  .option("--entry <path>", "Override detected entrypoint path")
  .action((
    repoPath = ".",
    opts: {
      apply?: boolean;
      force?: boolean;
      mode?: string;
      entry?: string;
      dryRun?: boolean;
      "dry-run"?: boolean;
    }
  ) => {
    const mode = opts.mode === "selective" ? "selective" : "auto";
    const dryRun = Boolean(opts.dryRun || opts["dry-run"] || !opts.apply);
    const preview = previewInstrumentation(repoPath, {
      mode,
      ...(opts.entry ? { entry: opts.entry } : {}),
    });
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
    if (dryRun || !opts.apply) {
      console.log("\nDry-run only. Re-run with --apply to write files.");
      return;
    }
    const applied = applyInstrumentation(repoPath, {
      force: opts.force,
      mode,
      ...(opts.entry ? { entry: opts.entry } : {}),
    });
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
  .option("--force", "Overwrite files even if edited after mole init")
  .action((repoPath = ".", opts: { force?: boolean } = {}) => {
    const abs = path.resolve(repoPath);

    const tryUndoAt = (target: string): "ok" | "blocked" | "missing" => {
      const backup = readMoleBackup(target);
      const moleDir = path.join(target, ".mole");
      const dbPath = path.join(moleDir, "agent.db");

      let files = backup?.files;
      if (!files && fs.existsSync(dbPath)) {
        const db = new MoleDb(dbPath);
        const scan = db.getLatestRepoScan(target);
        db.close();
        if (scan?.patch_json) {
          const patch = JSON.parse(scan.patch_json) as {
            files: Array<{
              path: string;
              previous: string | null;
              next: string;
              postInitSha256?: string;
            }>;
          };
          files = patch.files.map((f) => ({
            ...f,
            postInitSha256:
              f.postInitSha256 ??
              (f.next != null
                ? // legacy backups without hash — skip hash check unless --force
                  ""
                : ""),
          }));
        }
      }
      if (!files?.length) return "missing";

      try {
        undoInstrumentation(
          target,
          { files, gitignore: backup?.gitignore ?? null },
          { force: opts.force || files.some((f) => !f.postInitSha256) }
        );
      } catch (err) {
        if (err instanceof UndoBlockedError) {
          console.error(err.message);
          process.exitCode = 1;
          return "blocked";
        }
        throw err;
      }

      // Remove untracked .mole/ so git status is clean after a full undo.
      try {
        fs.rmSync(moleDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      console.log(`Reverted patch for ${target}`);
      return "ok";
    };

    const rootResult = tryUndoAt(abs);
    if (rootResult === "ok" || rootResult === "blocked") {
      if (rootResult === "blocked") process.exitCode = 1;
      return;
    }

    // Auto-discover workspace backups when run from repo root
    const discovered = discoverMoleBackups(abs).filter((d) => d !== abs);
    if (discovered.length === 1) {
      const result = tryUndoAt(discovered[0]!);
      if (result === "blocked" || result === "missing") process.exitCode = 1;
      return;
    }
    if (discovered.length > 1) {
      console.error(
        `Multiple .mole-backup directories found. Re-run with an explicit path:\n${discovered
          .map((d) => `  mole undo ${path.relative(abs, d) || "."}`)
          .join("\n")}`
      );
      process.exitCode = 1;
      return;
    }

    console.error(
      `No mole backup found under ${abs} (looked for .mole-backup/ and .mole/agent.db). Nothing to undo.`
    );
    process.exitCode = 1;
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
    const dbPath = resolveMcpDbPath(opts);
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
cli.version(MOLE_VERSION);

const args = process.argv.slice(2);
if (args.length === 0) {
  cli.outputHelp();
  process.exit(0);
}
cli.parse();

// Ensure shebang entry resolves when executed via node dist/cli/index.js
void fileURLToPath;
