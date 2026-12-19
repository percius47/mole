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

export interface AppliedPatch {
  repoPath: string;
  files: Array<{ path: string; previous: string | null; next: string }>;
  unifiedDiff: string;
  profile: RepoProfile;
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
    return targets.filter((t) => dirty.has(t) || dirty.has(t.replace(/^\.\//, "")));
  } catch {
    return [];
  }
}

function readExisting(repoPath: string, rel: string): string | null {
  const full = path.join(repoPath, rel);
  if (!fs.existsSync(full)) return null;
  return fs.readFileSync(full, "utf8");
}

export function previewInstrumentation(
  repoPath: string,
  opts: { mode?: MoleInitMode } = {}
): PatchPreview {
  const mode: MoleInitMode = opts.mode === "selective" ? "selective" : "auto";
  const profile = scanRepo(repoPath);
  const patch = proposeInstrumentation(profile, { mode });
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
  opts: { force?: boolean; mode?: MoleInitMode } = {}
): AppliedPatch {
  const preview = previewInstrumentation(repoPath, { mode: opts.mode });
  if (preview.dirtyFiles.length && !opts.force) {
    throw new Error(
      `Refusing to clobber dirty git files: ${preview.dirtyFiles.join(", ")}. Re-run with --force or commit/stash first.`
    );
  }

  const applied: AppliedPatch["files"] = [];
  for (const f of preview.patch.files) {
    const full = path.join(preview.profile.repoPath, f.path);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const previous = readExisting(preview.profile.repoPath, f.path);
    let next = previous ?? "";
    if (f.action === "create") next = f.content;
    else if (f.action === "prepend") next = f.content + (previous ?? "");
    else if (f.action === "append") next = (previous ?? "") + f.content;
    fs.writeFileSync(full, next, "utf8");
    applied.push({ path: f.path, previous, next });
  }

  return {
    repoPath: preview.profile.repoPath,
    files: applied,
    unifiedDiff: preview.unifiedDiff,
    profile: preview.profile,
  };
}

export function undoInstrumentation(
  repoPath: string,
  patchRecord: AppliedPatch | { files: AppliedPatch["files"] }
): void {
  const abs = path.resolve(repoPath);
  for (const f of patchRecord.files) {
    const full = path.join(abs, f.path);
    if (f.previous == null) {
      if (fs.existsSync(full)) fs.unlinkSync(full);
    } else {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, f.previous, "utf8");
    }
  }
}
