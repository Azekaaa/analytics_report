// Tests for frontend/dev_server.js's same-origin API proxy — code
// review follow-up (Priority 2).
//
// `isApiRequest` is pure and unit-tested directly. The actual proxy
// behavior (streaming a request through to a real backend, and the
// 502 case when the backend is unreachable) is covered by a live
// integration test that spawns both a real backend subprocess and this
// dev server, matching the pattern already established in
// tests/e2e/dashboard.e2e.test.js.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isApiRequest } from "../dev_server.js";

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url)); // .../frontend/tests
const FRONTEND_DIR = path.resolve(TESTS_DIR, ".."); // .../frontend
const PROJECT_ROOT = path.resolve(FRONTEND_DIR, ".."); // project root

// --- isApiRequest: pure routing logic -------------------------------------

test("isApiRequest recognizes every backend API path", () => {
  assert.equal(isApiRequest("/health"), true);
  assert.equal(isApiRequest("/upload"), true);
  assert.equal(isApiRequest("/dashboard"), true);
  assert.equal(isApiRequest("/at-risk/export"), true);
});

test("isApiRequest recognizes API paths with a query string", () => {
  assert.equal(isApiRequest("/dashboard?manager=Mgr1"), true);
  assert.equal(isApiRequest("/at-risk/export?manager=Mgr1&coach=CoachA"), true);
});

test("isApiRequest returns false for static file paths", () => {
  assert.equal(isApiRequest("/"), false);
  assert.equal(isApiRequest("/index.html"), false);
  assert.equal(isApiRequest("/src/app.js"), false);
  assert.equal(isApiRequest("/style.css"), false);
});

test("isApiRequest does not match an unrelated path with a similar prefix", () => {
  assert.equal(isApiRequest("/dashboards"), false);
  assert.equal(isApiRequest("/healthcheck"), false);
});

// --- live proxy integration test ------------------------------------------

function mktempDir(prefix) {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

function waitForOk(url, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
        if (res.ok) return resolve();
      } catch {
        // not up yet
      }
      if (Date.now() > deadline) return reject(new Error(`timed out waiting for ${url}`));
      setTimeout(attempt, 150);
    };
    attempt();
  });
}

test("dev_server.js proxies a real request to the real backend on the same origin", async () => {
  const backendPort = 8196;
  const frontendPort = 5196;
  const dataDir = mktempDir("proxy-test-data-");

  const backendScript = `
import sys
sys.path.insert(0, ${JSON.stringify(PROJECT_ROOT)})
from backend.app import create_server
import datetime as dt
srv = create_server(host="127.0.0.1", port=${backendPort}, data_dir=${JSON.stringify(dataDir)}, today=dt.date(2024, 3, 15))
srv.serve_forever()
`;
  const backendProc = spawn("python3", ["-c", backendScript], { cwd: PROJECT_ROOT, stdio: "ignore" });
  const frontendProc = spawn("node", ["dev_server.js"], {
    cwd: FRONTEND_DIR,
    env: { ...process.env, PORT: String(frontendPort), BACKEND_PORT: String(backendPort) },
    stdio: "ignore",
  });

  try {
    await waitForOk(`http://127.0.0.1:${backendPort}/health`);
    await waitForOk(`http://127.0.0.1:${frontendPort}/`);

    // The critical assertion: hitting the FRONTEND's origin for an API
    // path returns the REAL backend's response, not a 404 — this is
    // exactly what a real browser page (client.js's relative fetch
    // calls) depends on.
    const response = await fetch(`http://127.0.0.1:${frontendPort}/health`, {
      signal: AbortSignal.timeout(5000),
    });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(body, { status: "ok" });
  } finally {
    backendProc.kill();
    frontendProc.kill();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("dev_server.js still serves static files correctly alongside the proxy", async () => {
  const frontendPort = 5197;
  const frontendProc = spawn("node", ["dev_server.js"], {
    cwd: FRONTEND_DIR,
    env: { ...process.env, PORT: String(frontendPort), BACKEND_PORT: "8197" },
    stdio: "ignore",
  });

  try {
    await waitForOk(`http://127.0.0.1:${frontendPort}/`);
    const response = await fetch(`http://127.0.0.1:${frontendPort}/`, { signal: AbortSignal.timeout(5000) });
    const text = await response.text();

    assert.equal(response.status, 200);
    assert.ok(text.includes("<title>"));
  } finally {
    frontendProc.kill();
  }
});

test("dev_server.js returns a clean 502 when the backend is unreachable, not a hang", async () => {
  const frontendPort = 5198;
  const frontendProc = spawn("node", ["dev_server.js"], {
    cwd: FRONTEND_DIR,
    // Nothing listening on this port — simulates the backend being down.
    env: { ...process.env, PORT: String(frontendPort), BACKEND_PORT: "8198" },
    stdio: "ignore",
  });

  try {
    await waitForOk(`http://127.0.0.1:${frontendPort}/`);
    const response = await fetch(`http://127.0.0.1:${frontendPort}/health`, {
      signal: AbortSignal.timeout(5000),
    });
    const body = await response.json();

    assert.equal(response.status, 502);
    assert.ok(body.detail.includes("Backend unreachable"));
  } finally {
    frontendProc.kill();
  }
});

test("real multipart file upload through the proxy preserves the actual file bytes", async () => {
  // Regression-adjacent: T22 found that capturing-and-replaying a
  // multipart body (via a different mechanism, Playwright's
  // postDataBuffer) can silently drop file content. This confirms the
  // proxy's direct-pipe approach does NOT have that problem.
  const backendPort = 8199 + 1; // avoid the port used by the 502 test above
  const frontendPort = 5199;
  const dataDir = mktempDir("proxy-upload-test-data-");
  const fixtureDir = mktempDir("proxy-upload-test-fixture-");
  const fixturePath = path.join(fixtureDir, "sample.xlsx");

  const genFixtureScript = `
import sys
sys.path.insert(0, ${JSON.stringify(PROJECT_ROOT)})
import datetime as dt
from backend.tests.fixtures.xlsx_builder import build_xlsx
headers = ["ID", "No", "Client ID", "Дата продажи", "Дата начала", "Дата окончания", "Обуч-ся", "Тренер", "Напр-ие", "Ответств-й"]
rows = [[1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31), "Proxy Test Member", "Coach1", "Yoga", "Mgr1"]]
with open(${JSON.stringify(fixturePath)}, "wb") as f:
    f.write(build_xlsx([headers, *rows]))
`;
  execFileSync("python3", ["-c", genFixtureScript], { cwd: PROJECT_ROOT });

  const backendScript = `
import sys
sys.path.insert(0, ${JSON.stringify(PROJECT_ROOT)})
from backend.app import create_server
import datetime as dt
srv = create_server(host="127.0.0.1", port=${backendPort}, data_dir=${JSON.stringify(dataDir)}, today=dt.date(2024, 3, 15))
srv.serve_forever()
`;
  const backendProc = spawn("python3", ["-c", backendScript], { cwd: PROJECT_ROOT, stdio: "ignore" });
  const frontendProc = spawn("node", ["dev_server.js"], {
    cwd: FRONTEND_DIR,
    env: { ...process.env, PORT: String(frontendPort), BACKEND_PORT: String(backendPort) },
    stdio: "ignore",
  });

  try {
    await waitForOk(`http://127.0.0.1:${backendPort}/health`);
    await waitForOk(`http://127.0.0.1:${frontendPort}/`);

    const fileBytes = readFileSync(fixturePath);
    const formData = new FormData();
    formData.append("file", new Blob([fileBytes]), "sample.xlsx");

    const response = await fetch(`http://127.0.0.1:${frontendPort}/upload`, {
      method: "POST",
      body: formData,
      signal: AbortSignal.timeout(8000),
    });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.at_risk.length, 1);
    assert.equal(body.at_risk[0].student_name, "Proxy Test Member");
  } finally {
    backendProc.kill();
    frontendProc.kill();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(fixtureDir, { recursive: true, force: true });
  }
});
