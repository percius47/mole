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
  ".next",
  "coverage",
  "__pycache__",
  ".mole",
  ".turbo",
  "target",
  "vendor",
]);

const MAX_FILES = 2000;
const MAX_FILE_BYTES = 256_000;

const NPM_SDKS: Array<{ name: string; keys: string[] }> = [
  { name: "openai", keys: ["openai"] },
  { name: "anthropic", keys: ["@anthropic-ai/sdk", "anthropic"] },
  { name: "vercel-ai", keys: ["ai", "@ai-sdk/openai", "@ai-sdk/anthropic"] },
  { name: "langchain", keys: ["langchain", "@langchain/core", "@langchain/openai"] },
  { name: "llamaindex", keys: ["llamaindex", "@llamaindex/core"] },
  { name: "crewai", keys: ["crewai"] },
  { name: "opentelemetry", keys: ["@opentelemetry/api", "@opentelemetry/sdk-node", "@opentelemetry/sdk-trace-node"] },
];

const PY_SDKS: Array<{ name: string; keys: string[] }> = [
  { name: "openai", keys: ["openai"] },
  { name: "anthropic", keys: ["anthropic"] },
  { name: "langchain", keys: ["langchain", "langchain-openai", "langchain_community"] },
  { name: "llamaindex", keys: ["llama-index", "llama_index"] },
  { name: "crewai", keys: ["crewai"] },
  { name: "opentelemetry", keys: ["opentelemetry-api", "opentelemetry-sdk", "opentelemetry-exporter-otlp"] },
  { name: "litellm", keys: ["litellm"] },
  { name: "google-genai", keys: ["google-genai", "google-generativeai"] },
];

const CALL_PATTERNS: Array<{ sdkHint: string; re: RegExp }> = [
  { sdkHint: "openai", re: /\b(openai|client)\.(chat\.completions\.create|responses\.create|completions\.create)\s*\(/g },
  { sdkHint: "anthropic", re: /\b(anthropic|client)\.messages\.create\s*\(/g },
  { sdkHint: "vercel-ai", re: /\b(generateText|streamText|generateObject|streamObject)\s*\(/g },
  { sdkHint: "langchain", re: /\b(ChatOpenAI|ChatAnthropic|createReactAgent|AgentExecutor)\s*\(/g },
  { sdkHint: "llamaindex", re: /\b(OpenAI|Anthropic|ReActAgent|VectorStoreIndex)\s*\(/g },
  { sdkHint: "crewai", re: /\b(Crew|Agent|Task)\s*\(/g },
  { sdkHint: "python-openai", re: /\b(chat\.completions\.create|AsyncOpenAI|OpenAI)\s*\(/g },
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
        "^" + cleaned.replace(/\./g, "\\.").replace(/\*\*/g, ".*").replace(/\*/g, "[^/]*") + "$"
      );
      if (re.test(norm)) return true;
    } else if (norm === cleaned || norm.startsWith(cleaned + "/")) {
      return true;
    }
  }
  return false;
}

function walkFiles(repoPath: string, patterns: string[]): string[] {
  const out: string[] = [];
  const stack = [repoPath];
  while (stack.length && out.length < MAX_FILES) {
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
        if (out.length >= MAX_FILES) break;
      }
    }
  }
  return out;
}

function detectNpmSdks(repoPath: string): DetectedSdk[] {
  const pkgPath = path.join(repoPath, "package.json");
  if (!fs.existsSync(pkgPath)) return [];
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const found: DetectedSdk[] = [];
    for (const sdk of NPM_SDKS) {
      for (const key of sdk.keys) {
        if (deps[key]) {
          found.push({
            name: sdk.name,
            ecosystem: "npm",
            source: "package.json",
            version: deps[key],
          });
          break;
        }
      }
    }
    return found;
  } catch {
    return [];
  }
}

function detectPySdks(repoPath: string): DetectedSdk[] {
  const found: DetectedSdk[] = [];
  const req = path.join(repoPath, "requirements.txt");
  const pyproject = path.join(repoPath, "pyproject.toml");
  let blob = "";
  if (fs.existsSync(req)) blob += fs.readFileSync(req, "utf8") + "\n";
  if (fs.existsSync(pyproject)) blob += fs.readFileSync(pyproject, "utf8") + "\n";
  if (!blob) return found;
  const lower = blob.toLowerCase();
  for (const sdk of PY_SDKS) {
    for (const key of sdk.keys) {
      if (lower.includes(key.toLowerCase())) {
        found.push({
          name: sdk.name,
          ecosystem: "python",
          source: fs.existsSync(req) ? "requirements.txt" : "pyproject.toml",
        });
        break;
      }
    }
  }
  return found;
}

function detectEntrypoints(repoPath: string, files: string[]): EntrypointHit[] {
  const hits: EntrypointHit[] = [];
  const candidates = [
    "src/index.ts",
    "src/index.js",
    "src/main.ts",
    "src/main.js",
    "index.ts",
    "index.js",
    "main.ts",
    "main.js",
    "app.ts",
    "app.js",
    "server.ts",
    "server.js",
    "main.py",
    "app.py",
    "src/main.py",
    "src/app.py",
  ];
  for (const c of candidates) {
    const full = path.join(repoPath, c);
    if (fs.existsSync(full)) {
      hits.push({ file: c, reason: "common entrypoint filename" });
    }
  }

  const pkgPath = path.join(repoPath, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
        main?: string;
        scripts?: Record<string, string>;
      };
      if (pkg.main) hits.push({ file: pkg.main, reason: "package.json main" });
    } catch {
      /* ignore */
    }
  }

  // Prefer unique
  const seen = new Set<string>();
  return hits.filter((h) => {
    if (seen.has(h.file)) return false;
    seen.add(h.file);
    return true;
  });
}

function detectCallSites(repoPath: string, files: string[]): CallSiteHit[] {
  const hits: CallSiteHit[] = [];
  const codeFiles = files.filter((f) => /\.(ts|tsx|js|jsx|mjs|cjs|py)$/.test(f));
  for (const file of codeFiles.slice(0, 400)) {
    let content: string;
    try {
      const st = fs.statSync(file);
      if (st.size > MAX_FILE_BYTES) continue;
      content = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const lines = content.split("\n");
    for (const pat of CALL_PATTERNS) {
      pat.re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = pat.re.exec(content))) {
        const idx = m.index;
        let lineNo = 1;
        for (let i = 0; i < idx; i++) if (content[i] === "\n") lineNo++;
        const start = Math.max(0, lineNo - 4);
        const end = Math.min(lines.length, lineNo + 11);
        const snippet = lines.slice(start, end).join("\n");
        hits.push({
          file: path.relative(repoPath, file),
          line: lineNo,
          snippet: snippet.slice(0, 800),
          sdkHint: pat.sdkHint,
        });
        if (hits.length >= 40) return hits;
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
  if (files.some((f) => /\.(ts|tsx|js|jsx)$/.test(f)) || npm.length) languages.push("typescript");
  if (files.some((f) => f.endsWith(".py")) || py.length) languages.push("python");

  let packageManager: string | undefined;
  if (fs.existsSync(path.join(abs, "pnpm-lock.yaml"))) packageManager = "pnpm";
  else if (fs.existsSync(path.join(abs, "yarn.lock"))) packageManager = "yarn";
  else if (fs.existsSync(path.join(abs, "package-lock.json"))) packageManager = "npm";
  else if (fs.existsSync(path.join(abs, "uv.lock"))) packageManager = "uv";
  else if (py.length) packageManager = "pip";

  // dedupe sdks by name+ecosystem
  const sdks = [...npm, ...py].filter(
    (s, i, arr) => arr.findIndex((x) => x.name === s.name && x.ecosystem === s.ecosystem) === i
  );

  return {
    repoPath: abs,
    languages,
    packageManager,
    sdks,
    entrypoints: detectEntrypoints(abs, files),
    callSites: detectCallSites(abs, files),
    scannedFiles: files.length,
    scannedAt: new Date().toISOString(),
  };
}
