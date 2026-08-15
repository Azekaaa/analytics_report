// Frontend end-to-end test suite — originally T22, rewritten for the
// local-script migration.
//
// LOCAL-SCRIPT MIGRATION: this suite used to spawn a real backend
// server and a real frontend dev server (proxying between them) and
// drive a browser against `http://127.0.0.1:<port>`. There's no server
// architecture left to spin up — this suite now runs the REAL
// `backend/local/run.py` (as a subprocess, exactly as a real user's
// `run.bat` would) against a generated fixture, then opens the REAL
// generated HTML file directly via a `file://` URL, which is the
// actual, final user experience this project now has.
//
// Also removed, per the approved architecture change: the drag-and-
// drop live-upload scenario. There's no upload UI anymore — changing
// the input file means replacing it and re-running the script, which
// this suite exercises via `run.py`'s CLI argument directly (the
// equivalent action), not a browser interaction.
//
// Unlike every DOM-touching gap documented throughout the original
// T12–T21 (all of which relied on dependency injection because no
// browser was thought to be available), this sandbox has a real Chrome
// binary (cached by `puppeteer`) and the globally-installed
// `playwright` npm package. This suite uses them together.
//
// DEVIATION (see /DEVIATIONS.md): the discovery paths below (a
// globally-installed `playwright`, a puppeteer-cached Chrome binary)
// are specific to THIS sandbox, not a normal project setup — a real
// project would have `playwright` as a devDependency and run
// `npx playwright install chromium` to fetch its own browser, neither
// of which is possible here (no npm registry access). This suite
// resolves both dynamically and skips gracefully — printing a message
// rather than failing — if either is absent, so it degrades safely
// on a machine without this sandbox's specific paths. Override
// discovery with `E2E_PLAYWRIGHT_ENTRY` / `E2E_CHROME_PATH` env vars.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url)); // .../frontend/tests/e2e
const FRONTEND_DIR = path.resolve(THIS_DIR, "..", ".."); // .../frontend
const PROJECT_ROOT = path.resolve(FRONTEND_DIR, ".."); // project root

function findChromeExecutable() {
  if (process.env.E2E_CHROME_PATH && existsSync(process.env.E2E_CHROME_PATH)) {
    return process.env.E2E_CHROME_PATH;
  }
  // $HOME and the actual owner of the puppeteer cache can differ in
  // this sandbox (observed: $HOME=/root, cache under /home/claude) —
  // check both rather than assuming they match.
  const candidateHomeDirs = [process.env.HOME, "/root", "/home/claude"].filter(Boolean);
  for (const homeDir of candidateHomeDirs) {
    const puppeteerChromeDir = path.join(homeDir, ".cache", "puppeteer", "chrome");
    try {
      for (const version of readdirSync(puppeteerChromeDir)) {
        const candidate = path.join(puppeteerChromeDir, version, "chrome-linux64", "chrome");
        if (existsSync(candidate)) {
          return candidate;
        }
      }
    } catch {
      // this candidate home dir has no puppeteer cache — try the next
    }
  }
  return null;
}

function findPlaywrightEntry() {
  const candidates = [
    process.env.E2E_PLAYWRIGHT_ENTRY,
    "/home/claude/.npm-global/lib/node_modules/playwright/index.mjs",
  ].filter(Boolean);
  return candidates.find((entry) => existsSync(entry)) || null;
}

const chromeExecutable = findChromeExecutable();
const playwrightEntry = findPlaywrightEntry();
const E2E_AVAILABLE = Boolean(chromeExecutable && playwrightEntry);

if (!E2E_AVAILABLE) {
  test("frontend e2e suite skipped: no browser tooling found in this environment", () => {
    console.log(
      "Skipping real-browser e2e tests: playwright/Chrome not found. " +
        "Set E2E_PLAYWRIGHT_ENTRY / E2E_CHROME_PATH to enable, or install " +
        "playwright + run `playwright install chromium` in a normal setup."
    );
  });
} else {
  const { chromium } = await import(playwrightEntry);
  await runE2eSuite(chromium);
}

// --- fixture generation ----------------------------------------------------

function generateFixtures(fixturesDir) {
  const script = `
import sys
sys.path.insert(0, ${JSON.stringify(PROJECT_ROOT)})
import datetime as dt
from backend.tests.fixtures.xlsx_builder import build_xlsx

headers = ["ID", "No", "Client ID", "Дата продажи", "Дата начала", "Дата окончания",
           "Обуч-ся", "Тренер", "Напр-ие", "Ответств-й"]

# Malformed fixture: a duplicate id and a missing client_id, for the
# data-quality notice.
malformed_rows = [
    [1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
     "Member One", "Coach1", "Yoga", "Mgr1"],
    [1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
     "Member One", "Coach1", "Yoga", "Mgr1"],
    [2, 101, None, dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
     "Member Two", "Coach2", "Swim", "Mgr2"],
]
with open(${JSON.stringify(path.join(fixturesDir, "malformed.xlsx"))}, "wb") as f:
    f.write(build_xlsx([headers, *malformed_rows]))

# No-amount fixture: two managers, no Amount column at all — for
# revenue-unavailable states, and reused for the filter-narrows-table check.
no_amount_rows = [
    [10, 200, "D1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
     "Alice Anderson", "CoachX", "Yoga", "MgrX"],
    [11, 201, "D2", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
     "Bob Baker", "CoachY", "Swim", "MgrY"],
]
with open(${JSON.stringify(path.join(fixturesDir, "no_amount.xlsx"))}, "wb") as f:
    f.write(build_xlsx([headers, *no_amount_rows]))

# Filter-coverage fixture: distinct coach/discipline/date values per
# row so coach, discipline, and date-range filters can each be
# exercised independently.
filter_rows = [
    [20, 300, "F1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
     "Carol Chen", "CoachAlpha", "Yoga", "MgrShared"],
    [21, 301, "F2", dt.date(2024, 2, 1), dt.date(2024, 2, 1), dt.date(2024, 6, 30),
     "Dave Diaz", "CoachBeta", "Pilates", "MgrShared"],
]
with open(${JSON.stringify(path.join(fixturesDir, "filters.xlsx"))}, "wb") as f:
    f.write(build_xlsx([headers, *filter_rows]))
`;
  execFileSync("python3", ["-c", script], { cwd: PROJECT_ROOT });
}

// --- running the real local pipeline (the actual run.bat/run.py path) -----

// Runs the REAL `run.py` as a subprocess against `inputPath`, exactly
// as a user's `run.bat` would (just with an isolated data dir via
// `RENEWAL_ANALYTICS_DATA_DIR`, so tests never touch the real project's
// `data/` folder — see backend/local/run.py's env-var override). Also
// stubs `webbrowser.open` via a temp sitecustomize-style shim, so this
// doesn't actually try to launch a browser twice — Playwright opens
// the resulting file itself, right after.
function runLocalPipeline(inputPath, dataDir) {
  const result = execFileSync(
    "python3",
    [path.join(PROJECT_ROOT, "run.py"), inputPath],
    {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        RENEWAL_ANALYTICS_DATA_DIR: dataDir,
        // Prevent webbrowser.open from trying to launch a real GUI
        // browser during the test run (there may be none, and
        // Playwright will open the file itself right after).
        BROWSER: "true", // POSIX "true" — a no-op command webbrowser can "launch"
      },
      encoding: "utf-8",
    }
  );
  const match = /Dashboard generated: (.+)/.exec(result);
  if (!match) {
    throw new Error(`run.py did not report a generated dashboard path. Output:\n${result}`);
  }
  return match[1].trim();
}

function mktempDir(prefix) {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

async function runE2eSuite(chromium) {
  const fixturesDir = mktempDir("e2e-fixtures-");
  generateFixtures(fixturesDir);

  let browser;

  try {
    browser = await chromium.launch({ executablePath: chromeExecutable, args: ["--no-sandbox"] });

    await test("the generated dashboard opens from a file:// URL with no network requests at all", async () => {
      const dataDir = mktempDir("e2e-data-");
      const outputPath = runLocalPipeline(path.join(fixturesDir, "no_amount.xlsx"), dataDir);

      const page = await browser.newPage();
      const requests = [];
      page.on("request", (req) => requests.push(req.url()));

      await page.goto(`file://${outputPath}`);
      await page.waitForSelector("#kpi-summary", { timeout: 5000 });

      assert.equal(requests.length, 1);
      assert.ok(requests[0].startsWith("file://"));

      await page.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    await test("the dashboard is fully populated on first paint — no upload step exists", async () => {
      const dataDir = mktempDir("e2e-data-");
      const outputPath = runLocalPipeline(path.join(fixturesDir, "no_amount.xlsx"), dataDir);

      const page = await browser.newPage();
      await page.goto(`file://${outputPath}`);

      await page.waitForSelector("#kpi-summary", { timeout: 5000 });
      assert.equal(await page.locator("#at-risk-table").count(), 1);
      assert.equal(await page.locator("#filter-bar").count(), 1);
      const sourceInfoText = await page.locator("#source-info").innerText();
      assert.ok(sourceInfoText.includes("no_amount.xlsx"), sourceInfoText);

      await page.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    await test("the malformed fixture surfaces the data-quality notice with real counts", async () => {
      const dataDir = mktempDir("e2e-data-");
      const outputPath = runLocalPipeline(path.join(fixturesDir, "malformed.xlsx"), dataDir);

      const page = await browser.newPage();
      await page.goto(`file://${outputPath}`);
      await page.waitForSelector(".data-quality-notice", { timeout: 5000 });

      const noticeText = await page.locator(".data-quality-notice").innerText();
      assert.ok(noticeText.includes("1 row skipped due to missing data"), noticeText);
      assert.ok(noticeText.includes("1 duplicate row skipped"), noticeText);

      await page.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    await test("the no-amount fixture surfaces revenue-unavailable in KPI summary and revenue chart", async () => {
      const dataDir = mktempDir("e2e-data-");
      const outputPath = runLocalPipeline(path.join(fixturesDir, "no_amount.xlsx"), dataDir);

      const page = await browser.newPage();
      await page.goto(`file://${outputPath}`);
      await page.waitForSelector("#kpi-summary .kpi-revenue-unavailable", { timeout: 5000 });

      const kpiNote = await page.locator("#kpi-summary .kpi-revenue-unavailable").innerText();
      assert.ok(kpiNote.includes("Revenue data not available"), kpiNote);

      const chartNote = await page.locator("#revenue-trend-chart .revenue-unavailable").innerText();
      assert.ok(chartNote.includes("Revenue data not available"), chartNote);

      await page.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    await test("changing the manager filter narrows the at-risk table via CLIENT-SIDE recompute, no network", async () => {
      const dataDir = mktempDir("e2e-data-");
      const outputPath = runLocalPipeline(path.join(fixturesDir, "no_amount.xlsx"), dataDir);

      const page = await browser.newPage();
      const requests = [];
      page.on("request", (req) => requests.push(req.url()));

      await page.goto(`file://${outputPath}`);
      await page.waitForSelector("#at-risk-table table", { timeout: 5000 });

      const beforeRows = await page.locator("#at-risk-table tbody tr").count();
      assert.equal(beforeRows, 2); // both Alice (MgrX) and Bob (MgrY)

      await page.selectOption("#filter-manager", "MgrX");
      await page.waitForFunction(
        () => document.querySelectorAll("#at-risk-table tbody tr").length === 1,
        { timeout: 5000 }
      );

      const afterRowText = await page.locator("#at-risk-table tbody tr").innerText();
      assert.ok(afterRowText.includes("Alice"), afterRowText);
      assert.ok(!afterRowText.includes("Bob"), afterRowText);

      // The critical assertion for this migration: filtering triggered
      // ZERO network requests — it's the same single file:// load as
      // before the filter was touched.
      assert.equal(requests.length, 1);

      await page.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    await test("clicking a column header sorts the at-risk table, ascending then descending", async () => {
      const dataDir = mktempDir("e2e-data-");
      const outputPath = runLocalPipeline(path.join(fixturesDir, "no_amount.xlsx"), dataDir);

      const page = await browser.newPage();
      await page.goto(`file://${outputPath}`);
      await page.waitForSelector("#at-risk-table table", { timeout: 5000 });

      const memberColumnHeader = page.locator('#at-risk-table th[data-column="student_name"]');

      await memberColumnHeader.click();
      await page.waitForFunction(
        () => document.querySelector('#at-risk-table th[data-column="student_name"]').textContent.includes("▲"),
        { timeout: 5000 }
      );
      let firstRowText = await page.locator("#at-risk-table tbody tr").first().innerText();
      assert.ok(firstRowText.includes("Alice"), firstRowText); // "Alice" < "Bob" ascending

      await memberColumnHeader.click();
      await page.waitForFunction(
        () => document.querySelector('#at-risk-table th[data-column="student_name"]').textContent.includes("▼"),
        { timeout: 5000 }
      );
      firstRowText = await page.locator("#at-risk-table tbody tr").first().innerText();
      assert.ok(firstRowText.includes("Bob"), firstRowText); // descending now

      await page.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    await test("clicking the CSV export button triggers a real browser download with correct content", async () => {
      const dataDir = mktempDir("e2e-data-");
      const outputPath = runLocalPipeline(path.join(fixturesDir, "no_amount.xlsx"), dataDir);

      const page = await browser.newPage();
      await page.goto(`file://${outputPath}`);
      await page.waitForSelector("#at-risk-export-button", { timeout: 5000 });

      const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 5000 }),
        page.click("#at-risk-export-button"),
      ]);

      assert.equal(download.suggestedFilename(), "at_risk.csv");
      const downloadPath = await download.path();
      const csvContent = readFileSync(downloadPath, "utf-8");
      assert.ok(csvContent.includes("Member Name,Discipline,Coach,Manager,End Date,Days Overdue,Status"));
      assert.ok(csvContent.includes("Alice Anderson"));
      assert.ok(csvContent.includes("Bob Baker"));

      await page.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    await test("dismissing the data-quality notice hides it", async () => {
      const dataDir = mktempDir("e2e-data-");
      const outputPath = runLocalPipeline(path.join(fixturesDir, "malformed.xlsx"), dataDir);

      const page = await browser.newPage();
      await page.goto(`file://${outputPath}`);
      await page.waitForSelector(".data-quality-notice", { timeout: 5000 });

      await page.click("#data-quality-dismiss-button");

      await page.waitForFunction(() => document.querySelector(".data-quality-notice") === null, {
        timeout: 5000,
      });
      assert.equal(await page.locator(".data-quality-notice").count(), 0);

      await page.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    await test("the coach filter narrows the at-risk table via client-side recompute", async () => {
      const dataDir = mktempDir("e2e-data-");
      const outputPath = runLocalPipeline(path.join(fixturesDir, "filters.xlsx"), dataDir);

      const page = await browser.newPage();
      await page.goto(`file://${outputPath}`);
      await page.waitForSelector("#at-risk-table table", { timeout: 5000 });
      assert.equal(await page.locator("#at-risk-table tbody tr").count(), 2);

      await page.selectOption("#filter-coach", "CoachAlpha");
      await page.waitForFunction(
        () => document.querySelectorAll("#at-risk-table tbody tr").length === 1,
        { timeout: 5000 }
      );
      const rowText = await page.locator("#at-risk-table tbody tr").first().innerText();
      assert.ok(rowText.includes("Carol"), rowText);

      await page.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    await test("the discipline filter narrows the at-risk table via client-side recompute", async () => {
      const dataDir = mktempDir("e2e-data-");
      const outputPath = runLocalPipeline(path.join(fixturesDir, "filters.xlsx"), dataDir);

      const page = await browser.newPage();
      await page.goto(`file://${outputPath}`);
      await page.waitForSelector("#at-risk-table table", { timeout: 5000 });

      await page.selectOption("#filter-discipline", "Pilates");
      await page.waitForFunction(
        () => document.querySelectorAll("#at-risk-table tbody tr").length === 1,
        { timeout: 5000 }
      );
      const rowText = await page.locator("#at-risk-table tbody tr").first().innerText();
      assert.ok(rowText.includes("Dave"), rowText);

      await page.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    await test("the date-range filter narrows the at-risk table via client-side recompute", async () => {
      const dataDir = mktempDir("e2e-data-");
      const outputPath = runLocalPipeline(path.join(fixturesDir, "filters.xlsx"), dataDir);

      const page = await browser.newPage();
      await page.goto(`file://${outputPath}`);
      await page.waitForSelector("#at-risk-table table", { timeout: 5000 });
      assert.equal(await page.locator("#at-risk-table tbody tr").count(), 2);

      // Excludes Dave's row (end_date 2024-06-30), keeps Carol's
      // (end_date 2024-01-31).
      await page.fill("#filter-date-to", "2024-02-01");
      await page.locator("#filter-date-to").dispatchEvent("change");
      await page.waitForFunction(
        () => document.querySelectorAll("#at-risk-table tbody tr").length === 1,
        { timeout: 5000 }
      );
      const rowText = await page.locator("#at-risk-table tbody tr").first().innerText();
      assert.ok(rowText.includes("Carol"), rowText);

      await page.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    await test("changing the input file (a new run.py invocation) produces a dashboard reflecting the new file", async () => {
      const dataDir = mktempDir("e2e-data-");
      runLocalPipeline(path.join(fixturesDir, "no_amount.xlsx"), dataDir);
      const secondOutputPath = runLocalPipeline(path.join(fixturesDir, "filters.xlsx"), dataDir);

      const page = await browser.newPage();
      await page.goto(`file://${secondOutputPath}`);
      await page.waitForSelector("#at-risk-table table", { timeout: 5000 });

      const tableText = await page.locator("#at-risk-table").innerText();
      assert.ok(tableText.includes("Carol"), tableText);
      assert.ok(!tableText.includes("Alice"), tableText); // the old fixture's data is gone

      // And the delta callout reflects a real comparison against the
      // first run's file (rotated to previous.xlsx).
      const deltaText = await page.locator("#delta-callout").innerText();
      assert.ok(!deltaText.includes("No prior upload"), deltaText);

      await page.close();
      rmSync(dataDir, { recursive: true, force: true });
    });
  } finally {
    if (browser) {
      await browser.close();
    }
    rmSync(fixturesDir, { recursive: true, force: true });
  }
}
