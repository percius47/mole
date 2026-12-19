import { chromium } from "playwright";
import path from "node:path";
import fs from "node:fs";

const OUT = "/opt/cursor/artifacts";
fs.mkdirSync(OUT, { recursive: true });

const LANDING = process.env.LANDING_URL || "http://127.0.0.1:4174";
const DASH = process.env.DASH_URL || "http://127.0.0.1:4318";

async function shot(page, name) {
  const file = path.join(OUT, name);
  await page.screenshot({ path: file, fullPage: false, type: "png" });
  console.log("wrote", file);
}

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
});
const page = await context.newPage();

// 1) Landing hero — H1 + mascot + dig layers peeking
await page.goto(LANDING + "/#top", { waitUntil: "networkidle" });
await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForTimeout(800);
const initBtn = page.locator('.dig-layers button:has-text("mole init")');
if (await initBtn.count()) {
  // Pre-select a dig layer for when dig peeks into frame
  await initBtn.click({ force: true }).catch(() => undefined);
}
await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForTimeout(400);
await shot(page, "landing-hero.png");

// 2) Landing pricing (2-tier) — reflects clean OSS + Mole Cloud section
await page.locator("#pricing").scrollIntoViewIfNeeded();
await page.waitForTimeout(600);
await page.evaluate(() => {
  const el = document.querySelector("#pricing");
  if (!el) return;
  const y = el.getBoundingClientRect().top + window.scrollY - 72;
  window.scrollTo(0, Math.max(0, y));
});
await page.waitForTimeout(400);
await shot(page, "landing-studio.png");

// 3) Dashboard traces
await page.goto(DASH + "/#/traces", { waitUntil: "networkidle" });
await page.waitForTimeout(900);
await shot(page, "dashboard-traces.png");

// 4) Dashboard graph — open first trace, select llm span
await page.locator(".data-table tbody tr").first().click();
await page.waitForTimeout(900);
const llm = page.locator(".wf-row").filter({ hasText: "chat.completions" }).first();
if (await llm.count()) await llm.click();
await page.waitForTimeout(500);
await shot(page, "dashboard-graph.png");

// 5) Agent panel
await page.goto(DASH + "/#/agent", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
const pathInput = page.locator(".card input").first();
if (await pathInput.count()) {
  await pathInput.fill("/workspace/tests/fixtures/ts-openai");
}
const scanBtn = page.getByRole("button", { name: /^Scan$/ });
if (await scanBtn.count()) {
  await scanBtn.click();
  await page.waitForTimeout(500);
}
const proposeBtn = page.getByRole("button", { name: /^Propose$/ });
if (await proposeBtn.count()) {
  await proposeBtn.click();
  await page.waitForTimeout(700);
}
await shot(page, "dashboard-agent.png");

await browser.close();
console.log("done");
