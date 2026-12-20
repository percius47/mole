import fs from "node:fs";
import path from "node:path";
import type {
  CallSiteHit,
  DetectedSdk,
  EntrypointHit,
  RepoProfile,
} from "../shared/types.js";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".venv",
  "venv",
  "dist",
  "build",
  "out",
  ".next",
  "coverage",
  "__pycache__",
  ".mole",
  ".mole-backup",
  ".turbo",
  "target",
  "vendor",
]);

const MAX_FILE_BYTES = 256_000;

const NPM_SDKS: Array<{ name: string; keys: string[] }> = [
  { name: "openai", keys: ["openai"] },
  { name: "anthropic", keys: ["@anthropic-ai/sdk", "anthropic"] },
  { name: "vercel-ai", keys: ["ai", "@ai-sdk/openai", "@ai-sdk/anthropic"] },
  { name: "langchain", keys: ["langchain", "@langchain/core", "@langchain/openai"] },
  { name: "llamaindex", keys: ["llamaindex", "@llamaindex/core"] },
  { name: "crewai", keys: ["crewai"] },
  { name: "litellm", keys: ["litellm"] },
  {
    name: "opentelemetry",
    keys: [
      "@opentelemetry/api",
      "@opentelemetry/sdk-node",
      "@opentelemetry/sdk-trace-node",
      "@opentelemetry/exporter-trace-otlp-http",
      "@opentelemetry/exporter-trace-otlp-proto",
    ],
  },
];

const PY_SDKS: Array<{ name: string; keys: string[] }> = [
  { name: "openai", keys: ["openai"] },
  { name: "anthropic", keys: ["anthropic"] },
  { name: "langchain", keys: ["langchain", "langchain-openai", "langchain_community"] },
  { name: "llamaindex", keys: ["llama-index", "llama_index"] },
  { name: "crewai", keys: ["crewai"] },
  {
    name: "opentelemetry",
    keys: [
      "opentelemetry-api",
      "opentelemetry-sdk",
      "opentelemetry-exporter-otlp",
    ],
  },
  { name: "litellm", keys: ["litellm"] },
  { name: "google-genai", keys: ["google-genai", "google-generativeai"] },
];

const BOOT_NAMES = new Set([
  "main.ts",
  "main.js",
  "main.mjs",
  "main.cjs",
  "server.ts",
  "server.js",
  "app.ts",
  "app.js",
  "boot.ts",
  "boot.js",
  "start.ts",
  "start.js",
  "main.py",
  "app.py",
]);

const CALL_PATTERNS: Array<{ sdkHint: string; re: RegExp }> = [
  {
    sdkHint: "openai",
    re: /\b(openai|client)\.(chat\.completions\.create|responses\.create|completions\.create)\s*\(/g,
  },
  { sdkHint: "anthropic", re: /\b(anthropic|client)\.messages\.create\s*\(/g },
  {
    sdkHint: "vercel-ai",
    re: /\b(generateText|streamText|generateObject|streamObject)\s*\(/g,
  },
  {
    sdkHint: "langchain",
    re: /\b(ChatOpenAI|ChatAnthropic|createReactAgent|AgentExecutor)\s*\(/g,
  },
  {
    sdkHint: "llamaindex",
    re: /\b(OpenAI|Anthropic|ReActAgent|VectorStoreIndex)\s*\(/g,
  },
  // crewai: only match when Python-ish Crew( / Agent( with crewai import context — handled separately
  { sdkHint: "python-openai", re: /\b(chat\.completions\.create|AsyncOpenAI|OpenAI)\s*\(/g },
  {
    sdkHint: "litellm",
    re: /\b(litellm|completion)\s*\(|\/chat\/completions\b/g,
  },
  {
    sdkHint: "openai-compat",
    re: /\/v1\/chat\/completions\b|\/chat\/completions\b/g,
  },
];

function readIgnorePatterns(repoPath: string): string[] {
  const gitignore = path.join(repoPath, ".gitignore");
  if (!fs.existsSync(gitignore)) return [];
  try {
    return fs
      .readFileSync(gitignore, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
  } catch {
    return [];
  }
}

function ignored(rel: string, patterns: string[]): boolean {
  const norm = rel.replace(/\\/g, "/");
  for (const p of patterns) {
    const cleaned = p.replace(/^\//, "").replace(/\/$/, "");
    if (!cleaned) continue;
    if (cleaned.includes("*")) {
      const re = new RegExp(
        "^" +
          cleaned
            .replace(/\./g, "\\.")
            .replace(/\*\*/g, ".*")
            .replace(/\*/g, "[^/]*") +
          "$"
      );
      if (re.test(norm)) return true;
    } else if (norm === cleaned || norm.startsWith(cleaned + "/")) {
      return true;
    }
  }
  return false;
}

/** Walk all source files — no hard file-count cap. */
function walkFiles(repoPath: string, patterns: string[]): string[] {
  const out: string[] = [];
  const stack = [repoPath];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.name.startsWith(".") && ent.name !== ".env.example") {
        if (ent.name !== ".gitignore") continue;
      }
      const full = path.join(dir, ent.name);
      const rel = path.relative(repoPath, full);
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        if (ignored(rel, patterns)) continue;
        stack.push(full);
      } else if (ent.isFile()) {
        if (ignored(rel, patterns)) continue;
        out.push(full);
      }
    }
  }
  return out;
}

function readJsonSafe(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Discover workspace package.json paths (root + pnpm/npm workspaces + apps/* + packages/*). */
export function discoverPackageJsonFiles(repoPath: string): string[] {
  const found = new Set<string>();
  const rootPkg = path.join(repoPath, "package.json");
  if (fs.existsSync(rootPkg)) found.add(rootPkg);

  const addGlobDir = (dir: string) => {
    const full = path.join(repoPath, dir);
    if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) return;
    for (const ent of fs.readdirSync(full, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const pkg = path.join(full, ent.name, "package.json");
      if (fs.existsSync(pkg)) found.add(pkg);
    }
  };

  // Conventional monorepo layouts
  addGlobDir("apps");
  addGlobDir("packages");
  addGlobDir("services");

  // package.json#workspaces
  const root = readJsonSafe(rootPkg);
  if (root) {
    const workspaces = root.workspaces;
    const patterns: string[] = [];
    if (Array.isArray(workspaces)) {
      for (const w of workspaces) if (typeof w === "string") patterns.push(w);
    } else if (workspaces && typeof workspaces === "object") {
      const pkgs = (workspaces as { packages?: unknown }).packages;
      if (Array.isArray(pkgs)) {
        for (const w of pkgs) if (typeof w === "string") patterns.push(w);
      }
    }
    for (const pat of patterns) {
      if (pat.endsWith("/*")) {
        addGlobDir(pat.slice(0, -2));
      } else {
        const pkg = path.join(repoPath, pat, "package.json");
        if (fs.existsSync(pkg)) found.add(pkg);
      }
    }
  }

  // pnpm-workspace.yaml
  const pnpmWs = path.join(repoPath, "pnpm-workspace.yaml");
  if (fs.existsSync(pnpmWs)) {
    try {
      const text = fs.readFileSync(pnpmWs, "utf8");
      for (const line of text.split("\n")) {
        const m = line.match(/^\s*-\s*['"]?([^'"#\s]+)['"]?/);
        if (!m?.[1]) continue;
        const pat = m[1];
        if (pat.endsWith("/*")) addGlobDir(pat.slice(0, -2));
        else {
          const pkg = path.join(repoPath, pat, "package.json");
          if (fs.existsSync(pkg)) found.add(pkg);
        }
      }
    } catch {
      /* ignore */
    }
  }

  return [...found];
}

function detectNpmSdksFromPkg(
  pkgPath: string,
  repoPath: string
): DetectedSdk[] {
  const pkg = readJsonSafe(pkgPath);
  if (!pkg) return [];
  const deps = {
    ...((pkg.dependencies as Record<string, string>) ?? {}),
    ...((pkg.devDependencies as Record<string, string>) ?? {}),
    ...((pkg.optionalDependencies as Record<string, string>) ?? {}),
    ...((pkg.peerDependencies as Record<string, string>) ?? {}),
  };
  const rel = path.relative(repoPath, pkgPath) || "package.json";
  const found: DetectedSdk[] = [];
  for (const sdk of NPM_SDKS) {
    for (const key of sdk.keys) {
      if (deps[key]) {
        found.push({
          name: sdk.name,
          ecosystem: "npm",
          source: rel,
          version: deps[key],
        });
        break;
      }
    }
  }
  return found;
}

function detectNpmSdks(repoPath: string): DetectedSdk[] {
  const pkgs = discoverPackageJsonFiles(repoPath);
  const all: DetectedSdk[] = [];
  for (const pkg of pkgs) {
    all.push(...detectNpmSdksFromPkg(pkg, repoPath));
  }
  return all;
}

function detectPySdks(repoPath: string): DetectedSdk[] {
  const found: DetectedSdk[] = [];
  const req = path.join(repoPath, "requirements.txt");
  const pyproject = path.join(repoPath, "pyproject.toml");
  let blob = "";
  let source = "requirements.txt";
  if (fs.existsSync(req)) blob += fs.readFileSync(req, "utf8") + "\n";
  if (fs.existsSync(pyproject)) {
    blob += fs.readFileSync(pyproject, "utf8") + "\n";
    if (!fs.existsSync(req)) source = "pyproject.toml";
  }
  // Also scan workspace Python deps
  for (const sub of ["apps", "packages", "services"]) {
    const dir = path.join(repoPath, sub);
    if (!fs.existsSync(dir)) continue;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      for (const name of ["requirements.txt", "pyproject.toml"]) {
        const f = path.join(dir, ent.name, name);
        if (fs.existsSync(f)) blob += fs.readFileSync(f, "utf8") + "\n";
      }
    }
  }
  if (!blob) return found;
  const lower = blob.toLowerCase();
  for (const sdk of PY_SDKS) {
    for (const key of sdk.keys) {
      if (lower.includes(key.toLowerCase())) {
        found.push({
          name: sdk.name,
          ecosystem: "python",
          source,
        });
        break;
      }
    }
  }
  return found;
}

function hasCrewaiEvidence(
  repoPath: string,
  files: string[],
  sdks: DetectedSdk[]
): boolean {
  if (sdks.some((s) => s.name === "crewai")) return true;
  // Import evidence in Python files only
  for (const file of files) {
    if (!file.endsWith(".py")) continue;
    try {
      const st = fs.statSync(file);
      if (st.size > MAX_FILE_BYTES) continue;
      const content = fs.readFileSync(file, "utf8");
      if (
        /\bimport\s+crewai\b/.test(content) ||
        /\bfrom\s+crewai\b/.test(content)
      ) {
        return true;
      }
    } catch {
      continue;
    }
  }
  // Dependency manifests
  for (const name of ["requirements.txt", "pyproject.toml", "package.json"]) {
    const full = path.join(repoPath, name);
    if (!fs.existsSync(full)) continue;
    try {
      if (/\bcrewai\b/i.test(fs.readFileSync(full, "utf8"))) return true;
    } catch {
      /* ignore */
    }
  }
  return false;
}

function isBarrelIndex(filePath: string): boolean {
  try {
    const content = fs.readFileSync(filePath, "utf8");
    const lines = content
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("//") && !l.startsWith("/*") && !l.startsWith("*"));
    if (!lines.length) return false;
    // Pure re-export barrel: only export * from / export { ... } from
    return lines.every(
      (l) =>
        /^export\s+\*\s+from\s+['"]/.test(l) ||
        /^export\s+\{[^}]*\}\s+from\s+['"]/.test(l) ||
        /^export\s+type\s+\{[^}]*\}\s+from\s+['"]/.test(l) ||
        /^export\s+\{[^}]*\}\s*;?$/.test(l)
    );
  } catch {
    return false;
  }
}

function entrypointScore(rel: string, full: string): number {
  const base = path.basename(rel);
  let score = 0;
  if (BOOT_NAMES.has(base)) score += 100;
  if (/(^|\/)(main|server|app|boot|start)\.(ts|js|mjs|cjs|py)$/.test(rel)) {
    score += 50;
  }
  if (base === "index.ts" || base === "index.js") {
    score += 10;
    if (isBarrelIndex(full)) score -= 80;
  }
  // Prefer files under src/ or apps/*/src/
  if (/(^|\/)src\//.test(rel)) score += 5;
  // Prefer shorter paths slightly
  score -= rel.split("/").length;
  return score;
}

function detectEntrypoints(repoPath: string, _files: string[]): EntrypointHit[] {
  const hits: EntrypointHit[] = [];
  const candidates = [
    "src/main.ts",
    "src/main.js",
    "src/server.ts",
    "src/app.ts",
    "src/boot.ts",
    "src/start.ts",
    "src/index.ts",
    "src/index.js",
    "main.ts",
    "main.js",
    "server.ts",
    "server.js",
    "app.ts",
    "app.js",
    "boot.ts",
    "start.ts",
    "index.ts",
    "index.js",
    "main.py",
    "app.py",
    "src/main.py",
    "src/app.py",
  ];

  // Also check apps/*/src/{main,server,app,boot,start,index}.{ts,js}
  for (const top of ["apps", "packages", "services"]) {
    const dir = path.join(repoPath, top);
    if (!fs.existsSync(dir)) continue;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      for (const name of [
        "src/main.ts",
        "src/server.ts",
        "src/app.ts",
        "src/boot.ts",
        "src/start.ts",
        "src/index.ts",
        "main.py",
        "src/main.py",
      ]) {
        candidates.push(path.join(top, ent.name, name));
      }
    }
  }

  for (const c of candidates) {
    const full = path.join(repoPath, c);
    if (!fs.existsSync(full)) continue;
    const base = path.basename(c);
    let reason = "common entrypoint filename";
    if (BOOT_NAMES.has(base)) reason = "boot file";
    else if (base.startsWith("index.") && isBarrelIndex(full)) {
      reason = "barrel index (low priority)";
    }
    hits.push({ file: c.replace(/\\/g, "/"), reason });
  }

  // package.json main / scripts across workspaces
  for (const pkgPath of discoverPackageJsonFiles(repoPath)) {
    const pkg = readJsonSafe(pkgPath);
    if (!pkg) continue;
    const pkgDir = path.dirname(pkgPath);
    const relDir = path.relative(repoPath, pkgDir);
    if (typeof pkg.main === "string") {
      const rel = path.join(relDir, pkg.main).replace(/\\/g, "/");
      const cleaned = rel.replace(/^\.\//, "");
      hits.push({
        file: cleaned.startsWith("/") ? cleaned.slice(1) : cleaned,
        reason: "package.json main",
      });
    }
  }

  // Rank + dedupe
  const scored = hits
    .map((h) => {
      const full = path.join(repoPath, h.file);
      return {
        ...h,
        score: fs.existsSync(full) ? entrypointScore(h.file, full) : -999,
      };
    })
    .filter((h) => h.score > -900);

  scored.sort((a, b) => b.score - a.score);

  const seen = new Set<string>();
  const out: EntrypointHit[] = [];
  for (const h of scored) {
    if (seen.has(h.file)) continue;
    seen.add(h.file);
    out.push({ file: h.file, reason: h.reason });
  }
  return out;
}

function detectCallSites(
  repoPath: string,
  files: string[],
  sdks: DetectedSdk[]
): CallSiteHit[] {
  const hits: CallSiteHit[] = [];
  const codeFiles = files.filter((f) =>
    /\.(ts|tsx|js|jsx|mjs|cjs|py)$/.test(f)
  );
  const crewaiOk = hasCrewaiEvidence(repoPath, files, sdks);

  for (const file of codeFiles) {
    let content: string;
    try {
      const st = fs.statSync(file);
      if (st.size > MAX_FILE_BYTES) continue;
      content = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const lines = content.split("\n");
    const isPy = file.endsWith(".py");

    // crewai: only when evidence exists, and only on Python Crew(/Agent( with import
    if (crewaiOk && isPy) {
      const hasImport =
        /\bimport\s+crewai\b/.test(content) || /\bfrom\s+crewai\b/.test(content);
      if (hasImport) {
        const re = /\b(Crew|Agent|Task)\s*\(/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(content))) {
          const idx = m.index;
          let lineNo = 1;
          for (let i = 0; i < idx; i++) if (content[i] === "\n") lineNo++;
          const start = Math.max(0, lineNo - 4);
          const end = Math.min(lines.length, lineNo + 11);
          hits.push({
            file: path.relative(repoPath, file),
            line: lineNo,
            snippet: lines.slice(start, end).join("\n").slice(0, 800),
            sdkHint: "crewai",
          });
          if (hits.length >= 80) return hits;
        }
      }
    }

    for (const pat of CALL_PATTERNS) {
      // Never match bare Task( as crewai in JS/TS — crewai handled above
      if (pat.sdkHint === "crewai") continue;
      pat.re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = pat.re.exec(content))) {
        const idx = m.index;
        let lineNo = 1;
        for (let i = 0; i < idx; i++) if (content[i] === "\n") lineNo++;
        const start = Math.max(0, lineNo - 4);
        const end = Math.min(lines.length, lineNo + 11);
        hits.push({
          file: path.relative(repoPath, file),
          line: lineNo,
          snippet: lines.slice(start, end).join("\n").slice(0, 800),
          sdkHint: pat.sdkHint,
        });
        if (hits.length >= 80) return hits;
      }
    }
  }
  return hits;
}

export function scanRepo(repoPath: string): RepoProfile {
  const abs = path.resolve(repoPath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    throw new Error(`Repo path not found: ${abs}`);
  }
  const patterns = readIgnorePatterns(abs);
  const files = walkFiles(abs, patterns);
  const npm = detectNpmSdks(abs);
  const py = detectPySdks(abs);
  const languages: string[] = [];
  if (files.some((f) => /\.(ts|tsx|js|jsx)$/.test(f)) || npm.length) {
    languages.push("typescript");
  }
  if (files.some((f) => f.endsWith(".py")) || py.length) {
    languages.push("python");
  }

  let packageManager: string | undefined;
  if (fs.existsSync(path.join(abs, "pnpm-lock.yaml"))) packageManager = "pnpm";
  else if (fs.existsSync(path.join(abs, "yarn.lock"))) packageManager = "yarn";
  else if (fs.existsSync(path.join(abs, "package-lock.json"))) {
    packageManager = "npm";
  } else if (fs.existsSync(path.join(abs, "uv.lock"))) packageManager = "uv";
  else if (py.length) packageManager = "pip";

  const sdks = [...npm, ...py].filter(
    (s, i, arr) =>
      arr.findIndex((x) => x.name === s.name && x.ecosystem === s.ecosystem) ===
      i
  );

  // If litellm / openai-compat call sites exist, ensure litellm sdk is listed
  const callSites = detectCallSites(abs, files, sdks);
  if (
    callSites.some(
      (c) => c.sdkHint === "litellm" || c.sdkHint === "openai-compat"
    ) &&
    !sdks.some((s) => s.name === "litellm" || s.name === "openai")
  ) {
    sdks.push({
      name: "litellm",
      ecosystem: "other",
      source: "http-callsite",
    });
  }

  return {
    repoPath: abs,
    languages,
    packageManager,
    sdks,
    entrypoints: detectEntrypoints(abs, files),
    callSites,
    scannedFiles: files.length,
    scannedAt: new Date().toISOString(),
  };
}
