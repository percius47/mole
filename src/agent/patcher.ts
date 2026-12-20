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

/** Exact `.gitignore` lines `mole init` appended (so `mole undo` can remove them). */
export interface GitignoreEditRecord {
  /** Absolute path to the `.gitignore` file that was modified. */
  path: string;
  /** Lines that were newly added (e.g. `.mole/`, `.mole-backup/`). */
  addedLines: string[];
}

export interface MoleBackupMeta {
  version: 1;
  createdAt: string;
  repoPath: string;
  files: AppliedFileRecord[];
  gitignore?: GitignoreEditRecord | null;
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

/** Walk up from `start` to find the nearest directory containing `.git`. */
export function findGitRoot(start: string): string | null {
  let cur = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(cur, ".git"))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

const GITIGNORE_ENTRIES = [".mole/", ".mole-backup/"] as const;

function ignoresMoleEntry(lines: string[], entry: string): boolean {
  const bare = entry.replace(/\/$/, "");
  return lines.some(
    (l) =>
      l === entry ||
      l === bare ||
      l === `**/${entry}` ||
      l === `**/${bare}`
  );
}

/**
 * Ensure `.mole/` and `.mole-backup/` are ignored.
 * Prefers the nearest git root's `.gitignore` (so `mole init apps/api` updates
 * the monorepo root). Falls back to the target directory's `.gitignore`.
 * Returns the edit record (path + lines actually added) or null if unchanged.
 */
export function ensureMoleGitignore(targetPath: string): GitignoreEditRecord | null {
  const abs = path.resolve(targetPath);
  const gitRoot = findGitRoot(abs);
  const giDir = gitRoot ?? abs;
  const gi = path.join(giDir, ".gitignore");
  if (!fs.existsSync(gi)) {
    // Not in a git repo (or no gitignore at root): only touch target .gitignore
    // when it already exists.
    if (gitRoot) {
      // Git repo but missing .gitignore — create one at the root.
      const addedLines = [...GITIGNORE_ENTRIES];
      fs.writeFileSync(gi, `${addedLines.join("\n")}\n`, "utf8");
      return { path: gi, addedLines };
    }
    const local = path.join(abs, ".gitignore");
    if (!fs.existsSync(local)) return null;
    return appendGitignoreEntries(local);
  }
  return appendGitignoreEntries(gi);
}

function appendGitignoreEntries(giPath: string): GitignoreEditRecord | null {
  const text = fs.readFileSync(giPath, "utf8");
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const missing = GITIGNORE_ENTRIES.filter((e) => !ignoresMoleEntry(lines, e));
  if (!missing.length) return null;
  const suffix = text.endsWith("\n") || text.length === 0 ? "" : "\n";
  fs.writeFileSync(giPath, `${text}${suffix}${missing.join("\n")}\n`, "utf8");
  return { path: giPath, addedLines: missing.map(String) };
}

/** Remove exact lines previously added by mole init from a `.gitignore`. */
export function revertMoleGitignore(edit: GitignoreEditRecord | null | undefined): boolean {
  if (!edit?.path || !edit.addedLines?.length) return false;
  if (!fs.existsSync(edit.path)) return false;
  const text = fs.readFileSync(edit.path, "utf8");
  const remove = new Set(edit.addedLines.map((l) => l.trim()).filter(Boolean));
  const nextLines = text.split(/\r?\n/).filter((line) => {
    const trimmed = line.trim();
    if (!trimmed) return true;
    return !remove.has(trimmed);
  });
  // Drop trailing empty lines introduced by filtering, keep a single trailing newline.
  while (nextLines.length && nextLines[nextLines.length - 1] === "") {
    nextLines.pop();
  }
  const next = nextLines.length ? `${nextLines.join("\n")}\n` : "";
  if (next === text) return false;
  fs.writeFileSync(edit.path, next, "utf8");
  return true;
}

function backupDir(repoPath: string): string {
  return path.join(repoPath, ".mole-backup");
}

export function writeMoleBackup(
  repoPath: string,
  files: AppliedFileRecord[],
  gitignore?: GitignoreEditRecord | null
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
    gitignore: gitignore ?? null,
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

  // Record gitignore edits in backup meta BEFORE writing backup so undo can revert them.
  const gitignore = ensureMoleGitignore(preview.profile.repoPath);
  writeMoleBackup(preview.profile.repoPath, applied, gitignore);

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
  patchRecord:
    | AppliedPatch
    | { files: AppliedFileRecord[]; gitignore?: GitignoreEditRecord | null },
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

  // Revert exact .gitignore lines recorded during init (if any).
  const gitignore =
    "gitignore" in patchRecord
      ? patchRecord.gitignore
      : readMoleBackup(abs)?.gitignore;
  revertMoleGitignore(gitignore ?? null);

  // Remove backup dir after successful undo
  try {
    fs.rmSync(backupDir(abs), { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}
