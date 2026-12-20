import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyInstrumentation,
  previewInstrumentation,
  undoInstrumentation,
} from "../src/agent/patcher.js";
import {
  filterSpansForIngest,
  matchGlobOrPrefix,
  parseSampleRate,
  shouldExportSpan,
  shouldSample,
} from "../src/shared/span-filters.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  delete process.env.MOLE_INCLUDE_SPANS;
  delete process.env.MOLE_EXCLUDE_SPANS;
  delete process.env.MOLE_SAMPLE_RATE;
  delete process.env.MOLE_MODE;
});

describe("span filter helpers", () => {
  it("matches glob/prefix patterns", () => {
    expect(matchGlobOrPrefix("planner.run", ["planner.*"])).toBe(true);
    expect(matchGlobOrPrefix("tool.search", ["tool.*"])).toBe(true);
    expect(matchGlobOrPrefix("health.check", ["health.*"])).toBe(true);
    expect(matchGlobOrPrefix("mole.init", ["*.init"])).toBe(true);
    expect(matchGlobOrPrefix("other", ["planner.*"])).toBe(false);
  });

  it("respects MOLE_SAMPLE_RATE", () => {
    expect(parseSampleRate("0.5")).toBe(0.5);
    expect(parseSampleRate("0")).toBe(0);
    expect(shouldSample(1)).toBe(true);
    expect(shouldSample(0)).toBe(false);
    expect(shouldSample(0.5, () => 0.4)).toBe(true);
    expect(shouldSample(0.5, () => 0.9)).toBe(false);
  });

  it("applies include/exclude span filters", () => {
    expect(
      shouldExportSpan({
        name: "planner.run",
        includeSpans: ["planner.*"],
        excludeSpans: [],
        sampleRate: 1,
      })
    ).toBe(true);
    expect(
      shouldExportSpan({
        name: "health.check",
        includeSpans: ["planner.*"],
        sampleRate: 1,
      })
    ).toBe(false);
    expect(
      shouldExportSpan({
        name: "planner.run",
        excludeSpans: ["planner.*"],
        sampleRate: 1,
      })
    ).toBe(false);
  });

  it("filters ingest spans via env", () => {
    process.env.MOLE_INCLUDE_SPANS = "planner.*,tool.*";
    process.env.MOLE_EXCLUDE_SPANS = "mole.init";
    process.env.MOLE_SAMPLE_RATE = "1";
    const out = filterSpansForIngest([
      { name: "planner.run", attributes: {} },
      { name: "mole.init", attributes: {} },
      { name: "health.check", attributes: {} },
      { name: "tool.search", attributes: {} },
    ]);
    expect(out.map((s) => s.name)).toEqual(["planner.run", "tool.search"]);
  });
});

describe("mole init --mode selective", () => {
  it("generates TS bootstrap with withMoleTrace + MOLE_MODE selective", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mole-sel-ts-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "tmp", main: "src/index.ts", dependencies: { openai: "^4.0.0" } })
    );
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src/index.ts"), `export async function main() { return "ok"; }\n`);

    const preview = previewInstrumentation(dir, { mode: "selective" });
    expect(preview.mode).toBe("selective");
    expect(preview.patch.envSnippet).toContain("MOLE_MODE=selective");
    expect(preview.unifiedDiff).toContain("withMoleTrace");
    expect(preview.unifiedDiff).toContain("moleSpan");
    expect(preview.unifiedDiff).toContain("MOLE_INCLUDE_SPANS");
    expect(preview.unifiedDiff).toContain("MOLE_EXCLUDE_SPANS");
    expect(preview.unifiedDiff).toContain("MOLE_SAMPLE_RATE");
    const bootstrapFile = preview.patch.files.find((f) =>
      f.path.endsWith("mole_tracing.ts")
    );
    expect(bootstrapFile?.content).toContain('MODE === "selective"');

    const applied = applyInstrumentation(dir, { mode: "selective" });
    const bootstrap = fs.readFileSync(path.join(dir, "src/mole_tracing.ts"), "utf8");
    expect(bootstrap).toContain("export async function withMoleTrace");
    expect(bootstrap).toContain("export function moleSpan");
    expect(bootstrap).toContain("MOLE_INCLUDE_ROUTES");
    undoInstrumentation(dir, applied);
    expect(fs.existsSync(path.join(dir, "src/mole_tracing.ts"))).toBe(false);
  });

  it("generates Python bootstrap with @mole.trace and mole.span", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mole-sel-py-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, "requirements.txt"), "anthropic\n");
    fs.writeFileSync(path.join(dir, "main.py"), "def main():\n    return 1\n");

    const applied = applyInstrumentation(dir, { mode: "selective" });
    const bootstrap = fs.readFileSync(path.join(dir, "mole_tracing.py"), "utf8");
    expect(bootstrap).toContain("def trace(");
    expect(bootstrap).toContain("def span(");
    expect(bootstrap).toContain('MODE == "selective"');
    expect(bootstrap).toContain("MOLE_INCLUDE_SPANS");
    expect(bootstrap).toContain("MOLE_SAMPLE_RATE");
    expect(applied.files.some((f) => f.path === "mole_tracing.py")).toBe(true);
    undoInstrumentation(dir, applied);
  });
});
