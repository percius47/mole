import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import type { MoleInitMode, ProposedPatch } from "./templates.js";
import { proposeInstrumentation, renderUnifiedDiff } from "./templates.js";
import { scanRepo } from "./scanner.js";
import type { RepoProfile } from "../shared/types.js";

export type { MoleInitMode };

export interface PatchPreview {
  profile: RepoProfile;
  patch: ProposedPatch;
  unifiedDiff: string;
  dirtyFiles: string[];
  mode: MoleInitMode;
}

export interface AppliedFileRecord {
  path: string;
  previous: string | null;
  next: string;
  /** SHA-256 of the post-init file contents. */
  postInitSha256?: string;
}

export interface AppliedPatch {
  repoPath: string;
  files: AppliedFileRecord[];
  unifiedDiff: string;
  profile: RepoProfile;
}

export interface MoleBackupMeta {
  version: 1;
  createdAt: string;
  repoPath: string;
  files: AppliedFileRecord[];
}

function isGitRepo(repoPath: string): boolean {
  return fs.existsSync(path.join(repoPath, ".git"));
}

function gitDirtyFiles(repoPath: string, targets: string[]): string[] {
  if (!isGitRepo(repoPath)) return [];
  try {
    const out = execSync("git status --porcelain", {
      cwd: repoPath,
      encoding: "utf8",
    });
    const dirty = new Set(
      out
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => l.replace(/^\?\? /, "").replace(/^.. /, "").trim())
    );
    return targets.filter(
      (t) => dirty.has(t) || dirty.has(t.replace(/^\.\//, ""))
    );
  } catch {
    return [];
  }
}

function readExisting(repoPath: string, rel: string): string | null {
  const full = path.join(repoPath, rel);
  if (!fs.existsSync(full)) return null;
  return fs.readFileSync(full, "utf8");
}

export function sha256Text(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/** Ensure `.mole/` is listed in `.gitignore` when a gitignore exists. */
export function ensureMoleGitignore(repoPath: string): boolean {
  const gi = path.join(repoPath, ".gitignore");
  if (!fs.existsSync(gi)) return false;
  const text = fs.readFileSync(gi, "utf8");
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  if (lines.some((l) => l === ".mole/" || l === ".mole" || l === "**/.mole/")) {
    return false;
  }
  const suffix = text.endsWith("\n") || text.length === 0 ? "" : "\n";
  fs.writeFileSync(gi, `${text}${suffix}.mole/\n`, "utf8");
  return true;
}

function backupDir(repoPath: string): string {
  return path.join(repoPath, ".mole-backup");
}

export function writeMoleBackup(
  repoPath: string,
  files: AppliedFileRecord[]
): void {
  const dir = backupDir(repoPath);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of files) {
    const safe = f.path.replace(/[\\/]/g, "__");
    if (f.previous != null) {
      fs.writeFileSync(path.join(dir, `${safe}.previous`), f.previous, "utf8");
    } else {
      // Marker for created files
      fs.writeFileSync(path.join(dir, `${safe}.created`), "", "utf8");
    }
    fs.writeFileSync(path.join(dir, `${safe}.next`), f.next, "utf8");
  }
  const meta: MoleBackupMeta = {
    version: 1,
    createdAt: new Date().toISOString(),
    repoPath,
    files,
  };
  fs.writeFileSync(
    path.join(dir, "meta.json"),
    JSON.stringify(meta, null, 2),
    "utf8"
  );
}

export function readMoleBackup(repoPath: string): MoleBackupMeta | null {
  const metaPath = path.join(backupDir(repoPath), "meta.json");
  if (!fs.existsSync(metaPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(metaPath, "utf8")) as MoleBackupMeta;
  } catch {
    return null;
  }
}

/** Discover `.mole-backup` dirs in root and immediate/workspace subdirs. */
export function discoverMoleBackups(rootPath: string): string[] {
  const abs = path.resolve(rootPath);
  const found: string[] = [];
  if (fs.existsSync(path.join(abs, ".mole-backup", "meta.json"))) {
    found.push(abs);
  }
  const addChildren = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const child = path.join(dir, ent.name);
      if (fs.existsSync(path.join(child, ".mole-backup", "meta.json"))) {
        found.push(child);
      }
    }
  };
  addChildren(abs);
  for (const top of ["apps", "packages", "services"]) {
    addChildren(path.join(abs, top));
  }
  return [...new Set(found)];
}

export function previewInstrumentation(
  repoPath: string,
  opts: { mode?: MoleInitMode; entry?: string } = {}
): PatchPreview {
  const mode: MoleInitMode = opts.mode === "selective" ? "selective" : "auto";
  const profile = scanRepo(repoPath);
  const patch = proposeInstrumentation(profile, {
    mode,
    ...(opts.entry ? { entry: opts.entry } : {}),
  });
  const existing = new Map<string, string>();
  for (const f of patch.files) {
    const cur = readExisting(profile.repoPath, f.path);
    if (cur != null) existing.set(f.path, cur);
  }
  const unifiedDiff = renderUnifiedDiff(patch, existing);
  const dirtyFiles = gitDirtyFiles(
    profile.repoPath,
    patch.files.map((f) => f.path)
  );
  return { profile, patch, unifiedDiff, dirtyFiles, mode };
}

export function applyInstrumentation(
  repoPath: string,
  opts: { force?: boolean; mode?: MoleInitMode; entry?: string } = {}
): AppliedPatch {
  const preview = previewInstrumentation(repoPath, {
    mode: opts.mode,
    entry: opts.entry,
  });
  if (preview.dirtyFiles.length && !opts.force) {
    throw new Error(
      `Refusing to clobber dirty git files: ${preview.dirtyFiles.join(", ")}. Re-run with --force or commit/stash first.`
    );
  }

  const applied: AppliedFileRecord[] = [];
  for (const f of preview.patch.files) {
    const full = path.join(preview.profile.repoPath, f.path);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const previous = readExisting(preview.profile.repoPath, f.path);
    let next = previous ?? "";
    if (f.action === "create") next = f.content;
    else if (f.action === "prepend") next = f.content + (previous ?? "");
    else if (f.action === "append") next = (previous ?? "") + f.content;
    fs.writeFileSync(full, next, "utf8");
    applied.push({
      path: f.path,
      previous,
      next,
      postInitSha256: sha256Text(next),
    });
  }

  writeMoleBackup(preview.profile.repoPath, applied);
  ensureMoleGitignore(preview.profile.repoPath);

  return {
    repoPath: preview.profile.repoPath,
    files: applied,
    unifiedDiff: preview.unifiedDiff,
    profile: preview.profile,
  };
}

export class UndoBlockedError extends Error {
  constructor(
    message: string,
    public readonly changedFiles: string[]
  ) {
    super(message);
    this.name = "UndoBlockedError";
  }
}

export function undoInstrumentation(
  repoPath: string,
  patchRecord: AppliedPatch | { files: AppliedFileRecord[] },
  opts: { force?: boolean } = {}
): void {
  const abs = path.resolve(repoPath);
  const changed: string[] = [];

  for (const f of patchRecord.files) {
    const full = path.join(abs, f.path);
    const postHash =
      f.postInitSha256 ?? (f.next != null ? sha256Text(f.next) : null);
    if (!opts.force && postHash && fs.existsSync(full)) {
      const current = fs.readFileSync(full, "utf8");
      if (sha256Text(current) !== postHash) {
        changed.push(f.path);
      }
    }
  }

  if (changed.length && !opts.force) {
    throw new UndoBlockedError(
      `Refusing to overwrite files edited after mole init: ${changed.join(", ")}. Re-run with --force to overwrite anyway.`,
      changed
    );
  }

  for (const f of patchRecord.files) {
    const full = path.join(abs, f.path);
    if (f.previous == null) {
      if (fs.existsSync(full)) fs.unlinkSync(full);
    } else {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, f.previous, "utf8");
    }
  }

  // Remove backup dir after successful undo
  try {
    fs.rmSync(backupDir(abs), { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}
