// Tests for T20's CSV export wiring — client.js's fetchAtRiskExportCsv
// and AtRiskTable.js's exportAtRiskCsv/render button.
//
// The actual browser download (`triggerBrowserDownload`'s real
// `document.createElement("a")` + `.click()`) is untested here — no
// jsdom (see /DEVIATIONS.md). `exportAtRiskCsv` takes an injectable
// `triggerDownloadImpl`, which is literally what the ticket's own
// acceptance criterion asks for: "verified via mocked fetch and
// download trigger in tests."

import test from "node:test";
import assert from "node:assert/strict";
import { fetchAtRiskExportCsv } from "../src/api/client.js";
import { exportAtRiskCsv, renderAtRiskTableHtml } from "../src/components/AtRiskTable.js";

// --- client.js: fetchAtRiskExportCsv --------------------------------------

test("fetchAtRiskExportCsv builds a query-string-free URL when no filters are set", async () => {
  let receivedUrl;
  const mockFetch = async (url) => {
    receivedUrl = url;
    return { ok: true, blob: async () => new Blob(["csv-content"]) };
  };

  await fetchAtRiskExportCsv({}, mockFetch);

  assert.equal(receivedUrl, "/at-risk/export");
});

test("fetchAtRiskExportCsv builds correct query params matching current filter state", async () => {
  let receivedUrl;
  const mockFetch = async (url) => {
    receivedUrl = url;
    return { ok: true, blob: async () => new Blob(["csv-content"]) };
  };

  await fetchAtRiskExportCsv(
    { manager: "Mgr1", coach: "", discipline: "Yoga", dateFrom: "2024-01-01", dateTo: "" },
    mockFetch
  );

  const url = new URL(receivedUrl, "http://localhost");
  assert.equal(url.pathname, "/at-risk/export");
  assert.equal(url.searchParams.get("manager"), "Mgr1");
  assert.equal(url.searchParams.get("discipline"), "Yoga");
  assert.equal(url.searchParams.get("date_from"), "2024-01-01");
  assert.equal(url.searchParams.has("coach"), false);
  assert.equal(url.searchParams.has("date_to"), false);
});

test("fetchAtRiskExportCsv returns a Blob on success", async () => {
  const fakeBlob = new Blob(["a,b,c"]);
  const mockFetch = async () => ({ ok: true, blob: async () => fakeBlob });

  const result = await fetchAtRiskExportCsv({}, mockFetch);

  assert.equal(result, fakeBlob);
});

test("fetchAtRiskExportCsv raises a generic-typed error on a failure status", async () => {
  const mockFetch = async () => ({ ok: false, status: 500, blob: async () => new Blob([]) });

  await assert.rejects(
    () => fetchAtRiskExportCsv({}, mockFetch),
    (error) => {
      assert.equal(error.type, "generic");
      return true;
    }
  );
});

// --- AtRiskTable.js: exportAtRiskCsv (acceptance criteria) ----------------

test("exportAtRiskCsv fetches with exactly the current filter state", async () => {
  let receivedFilters;
  const fetchAtRiskExportImpl = async (filters) => {
    receivedFilters = filters;
    return new Blob(["csv"]);
  };
  const activeFilters = { manager: "Mgr1", coach: "CoachA", discipline: "", dateFrom: "", dateTo: "" };

  await exportAtRiskCsv(activeFilters, { fetchAtRiskExportImpl, triggerDownloadImpl: () => {} });

  assert.deepEqual(receivedFilters, activeFilters);
});

test("exportAtRiskCsv triggers the download with the fetched blob and the expected filename", async () => {
  const fakeBlob = new Blob(["a,b,c"]);
  let receivedBlob;
  let receivedFilename;
  const fetchAtRiskExportImpl = async () => fakeBlob;
  const triggerDownloadImpl = (blob, filename) => {
    receivedBlob = blob;
    receivedFilename = filename;
  };

  await exportAtRiskCsv({ manager: "", coach: "", discipline: "", dateFrom: "", dateTo: "" }, {
    fetchAtRiskExportImpl,
    triggerDownloadImpl,
  });

  assert.equal(receivedBlob, fakeBlob);
  assert.equal(receivedFilename, "at_risk.csv");
});

test("exportAtRiskCsv propagates a fetch failure without triggering a download", async () => {
  let downloadTriggered = false;
  const fetchAtRiskExportImpl = async () => {
    throw new Error("network down");
  };
  const triggerDownloadImpl = () => {
    downloadTriggered = true;
  };

  await assert.rejects(() =>
    exportAtRiskCsv({}, { fetchAtRiskExportImpl, triggerDownloadImpl })
  );
  assert.equal(downloadTriggered, false);
});

// --- render: export button present in both states ------------------------

test("the export button is present even when the at-risk table is empty", () => {
  const html = renderAtRiskTableHtml([{ id: 1, status: "renewed" }]);

  assert.ok(html.includes("at-risk-export-button"));
  assert.ok(html.includes("chart-placeholder"));
});

test("the export button is present alongside a populated table", () => {
  const html = renderAtRiskTableHtml([
    { id: 1, student_name: "A", status: "overdue_1mo", days_overdue: 10 },
  ]);

  assert.ok(html.includes("at-risk-export-button"));
  assert.ok(html.includes("<table"));
});
