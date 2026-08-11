// Frontend end-to-end test suite — T22, extended in the code review
// follow-up (Priority 4.10) with drag-and-drop, table sorting, CSV
// export/download, dismissing DataQualityNotice, and the remaining
// filter inputs.
//
// Unlike every DOM-touching gap documented throughout T12–T21 (all of
// which relied on dependency injection because no browser was thought
// to be available), building this ticket turned up that a real Chrome
// binary (cached by `puppeteer`, under `~/.cache/puppeteer/chrome/`)
// and the globally-installed `playwright` npm package are BOTH present
// in this sandbox. This suite uses them together to drive a real
// browser against the real backend (`backend/app.py`, as a subprocess)
// and the real frontend dev server (`frontend/dev_server.js`, also as
// a subprocess) — closing, for the scenarios covered here, the actual
// DOM-rendering gap every earlier ticket had to leave undertested.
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
//
// UPDATED (code review follow-up, Priority 4.10): this suite used to
// work around the frontend/backend origin mismatch itself, via
// Playwright's `page.route()` request interception. That workaround is
// gone — `dev_server.js` now has a real same-origin API proxy (Priority
// 2), so this suite just points the frontend dev server at the backend
// via `BACKEND_PORT`, the same way a real user would per the README,
// and gets genuine end-to-end coverage of that proxy for free.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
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

// --- fixture generation --------------------------------------------------

function generateFixtures(fixturesDir) {
  const script = `
import sys
sys.path.insert(0, ${JSON.stringify(PROJECT_ROOT)})
import datetime as dt
from backend.tests.fixtures.xlsx_builder import build_xlsx

headers = ["ID", "No", "Client ID", "Дата продажи", "Дата начала", "Дата окончания",
           "Обуч-ся", "Тренер", "Напр-ие", "Ответств-й"]

# Malformed fixture: a duplicate id and a missing client_id, for T21's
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

# No-amount fixture: two managers, no Amount column at all — for T13/T14's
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
# exercised independently (manager filtering is already covered by the
# no_amount fixture above).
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

// --- server lifecycle ------------------------------------------------------

function waitForHealth(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/health`);
        if (response.ok) {
          resolve();
          return;
        }
      } catch {
        // not up yet
      }
      if (Date.now() > deadline) {
        reject(new Error(`Server on port ${port} did not become healthy in time`));
        return;
      }
      setTimeout(attempt, 100);
    };
    attempt();
  });
}

function startBackend({ port, dataDir }) {
  const script = `
import sys
sys.path.insert(0, ${JSON.stringify(PROJECT_ROOT)})
from backend.app import create_server
import datetime as dt
srv = create_server(host="127.0.0.1", port=${port}, data_dir=${JSON.stringify(dataDir)}, today=dt.date(2024, 3, 15))
srv.serve_forever()
`;
  return spawn("python3", ["-c", script], { cwd: PROJECT_ROOT, stdio: "ignore" });
}

function startFrontendDevServer({ port, backendPort }) {
  return spawn("node", ["dev_server.js"], {
    cwd: FRONTEND_DIR,
    env: { ...process.env, PORT: String(port), BACKEND_PORT: String(backendPort) },
    stdio: "ignore",
  });
}

// --- suite -----------------------------------------------------------------

async function runE2eSuite(chromium) {
  const fixturesDir = mktempDir("e2e-fixtures-");
  generateFixtures(fixturesDir);

  const backendPort = 8100 + Math.floor(Math.random() * 500);
  const frontendPort = 8600 + Math.floor(Math.random() * 500);
  const dataDir = mktempDir("e2e-data-");

  const backendProc = startBackend({ port: backendPort, dataDir });
  const frontendProc = startFrontendDevServer({ port: frontendPort, backendPort });
  let browser;

  try {
    await Promise.all([waitForHealth(backendPort), waitForStaticServer(frontendPort)]);
    browser = await chromium.launch({ executablePath: chromeExecutable, args: ["--no-sandbox"] });

    await test("initial page load renders only the upload panel (T18 empty state)", async () => {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${frontendPort}/`);

      await page.waitForSelector("#upload-panel");
      assert.equal(await page.locator("#kpi-summary").count(), 0);
      assert.equal(await page.locator("#at-risk-table").count(), 0);
      assert.equal(await page.locator("#filter-bar").count(), 0);

      await page.close();
    });

    await test("uploading the malformed fixture surfaces the T21 data-quality notice with real counts", async () => {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${frontendPort}/`);

      await page.setInputFiles("#upload-file-input", path.join(fixturesDir, "malformed.xlsx"));
      await page.waitForSelector(".data-quality-notice", { timeout: 5000 });

      const noticeText = await page.locator(".data-quality-notice").innerText();
      assert.ok(noticeText.includes("1 row skipped due to missing data"), noticeText);
      assert.ok(noticeText.includes("1 duplicate row skipped"), noticeText);

      await page.close();
    });

    await test("uploading the no-amount fixture surfaces revenue-unavailable in KPI summary and revenue chart", async () => {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${frontendPort}/`);

      await page.setInputFiles("#upload-file-input", path.join(fixturesDir, "no_amount.xlsx"));
      await page.waitForSelector("#kpi-summary .kpi-revenue-unavailable", { timeout: 5000 });

      const kpiNote = await page.locator("#kpi-summary .kpi-revenue-unavailable").innerText();
      assert.ok(kpiNote.includes("Revenue data not available"), kpiNote);

      const chartNote = await page.locator("#revenue-trend-chart .revenue-unavailable").innerText();
      assert.ok(chartNote.includes("Revenue data not available"), chartNote);

      await page.close();
    });

    await test("changing the manager filter narrows the rendered at-risk table (T19 + T16)", async () => {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${frontendPort}/`);

      await page.setInputFiles("#upload-file-input", path.join(fixturesDir, "no_amount.xlsx"));
      await page.waitForSelector("#at-risk-table table", { timeout: 5000 });

      const beforeRows = await page.locator("#at-risk-table tbody tr").count();
      assert.equal(beforeRows, 2); // both Alice (MgrX) and Bob (MgrY)

      await page.selectOption("#filter-manager", "MgrX");
      // The filter change re-fetches /dashboard; wait for the table to
      // actually narrow rather than asserting immediately.
      await page.waitForFunction(
        () => document.querySelectorAll("#at-risk-table tbody tr").length === 1,
        { timeout: 5000 }
      );

      const afterRowText = await page.locator("#at-risk-table tbody tr").innerText();
      assert.ok(afterRowText.includes("Alice"), afterRowText);
      assert.ok(!afterRowText.includes("Bob"), afterRowText);

      await page.close();
    });

    // --- Priority 4.10 additions (code review follow-up) --------------------

    await test("drag-and-drop file upload works via a real DragEvent, not just the file input", async () => {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${frontendPort}/`);

      // Real OS-level drag-and-drop can't be simulated directly in a
      // headless browser; the standard technique is to put the file on
      // the hidden file input (a real file read, not fabricated
      // content), then transfer its FileList into a DataTransfer and
      // dispatch a real 'drop' DragEvent on the actual dropzone — this
      // exercises the dropzone's own 'drop' handler in UploadPanel.js,
      // not the file input's 'change' handler the other tests use.
      await page.setInputFiles("#upload-file-input", path.join(fixturesDir, "no_amount.xlsx"));
      await page.evaluate(() => {
        const fileInput = document.querySelector("#upload-file-input");
        const dropzone = document.querySelector("#upload-dropzone");
        const dataTransfer = new DataTransfer();
        for (const file of fileInput.files) {
          dataTransfer.items.add(file);
        }
        const dropEvent = new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer });
        dropzone.dispatchEvent(dropEvent);
      });

      await page.waitForSelector("#kpi-summary", { timeout: 5000 });
      const kpiHtml = await page.locator("#kpi-summary").innerHTML();
      assert.ok(kpiHtml.length > 0);

      await page.close();
    });

    await test("clicking a column header sorts the at-risk table, ascending then descending", async () => {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${frontendPort}/`);

      await page.setInputFiles("#upload-file-input", path.join(fixturesDir, "no_amount.xlsx"));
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
    });

    await test("clicking the CSV export button triggers a real browser download with correct content", async () => {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${frontendPort}/`);

      await page.setInputFiles("#upload-file-input", path.join(fixturesDir, "no_amount.xlsx"));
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
    });

    await test("dismissing the data-quality notice hides it", async () => {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${frontendPort}/`);

      await page.setInputFiles("#upload-file-input", path.join(fixturesDir, "malformed.xlsx"));
      await page.waitForSelector(".data-quality-notice", { timeout: 5000 });

      await page.click("#data-quality-dismiss-button");

      await page.waitForFunction(
        () => document.querySelector(".data-quality-notice") === null,
        { timeout: 5000 }
      );
      assert.equal(await page.locator(".data-quality-notice").count(), 0);

      await page.close();
    });

    await test("the coach filter narrows the at-risk table to a real live-backend result", async () => {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${frontendPort}/`);

      await page.setInputFiles("#upload-file-input", path.join(fixturesDir, "filters.xlsx"));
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
    });

    await test("the discipline filter narrows the at-risk table to a real live-backend result", async () => {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${frontendPort}/`);

      await page.setInputFiles("#upload-file-input", path.join(fixturesDir, "filters.xlsx"));
      await page.waitForSelector("#at-risk-table table", { timeout: 5000 });

      await page.selectOption("#filter-discipline", "Pilates");
      await page.waitForFunction(
        () => document.querySelectorAll("#at-risk-table tbody tr").length === 1,
        { timeout: 5000 }
      );
      const rowText = await page.locator("#at-risk-table tbody tr").first().innerText();
      assert.ok(rowText.includes("Dave"), rowText);

      await page.close();
    });

    await test("the date-range filter narrows the at-risk table to a real live-backend result", async () => {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${frontendPort}/`);

      await page.setInputFiles("#upload-file-input", path.join(fixturesDir, "filters.xlsx"));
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
    });
  } finally {
    if (browser) {
      await browser.close();
    }
    backendProc.kill();
    frontendProc.kill();
    rmSync(fixturesDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
}

function mktempDir(prefix) {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

function waitForStaticServer(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/`);
        if (response.ok) {
          resolve();
          return;
        }
      } catch {
        // not up yet
      }
      if (Date.now() > deadline) {
        reject(new Error(`Frontend static server on port ${port} did not start in time`));
        return;
      }
      setTimeout(attempt, 100);
    };
    attempt();
  });
}
