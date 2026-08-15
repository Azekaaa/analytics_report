// Tests for CSV export wiring — AtRiskTable.js's exportAtRiskCsv/
// buildAtRiskCsvFromState/render button, adapted for the local-script
// migration (no more fetch — the CSV is built locally from whatever
// at_risk list is currently displayed).
//
// The actual browser download (`triggerBrowserDownload`'s real
// `document.createElement("a")` + `.click()`) is untested here — no
// jsdom (see /DEVIATIONS.md). `exportAtRiskCsv` takes an injectable
// `triggerDownloadImpl`/`buildCsvImpl`, which is literally what the
// ticket's own acceptance criterion asks for: "verified via mocked
// fetch and download trigger in tests" (now "mocked CSV builder", same
// idea, no network involved anymore).

import test from "node:test";
import assert from "node:assert/strict";
import { buildAtRiskCsvFromState, exportAtRiskCsv, renderAtRiskTableHtml } from "../src/components/AtRiskTable.js";

// --- buildAtRiskCsvFromState: reads the currently-displayed at_risk list --

test("buildAtRiskCsvFromState builds CSV from whatever at_risk list is in state", () => {
  const getStateImpl = () => ({
    payload: {
      at_risk: [
        { student_name: "Alice", discipline: "Yoga", coach: "CoachA", manager: "Mgr1",
          end_date: "2024-01-31T00:00:00", days_overdue: 10, status: "overdue_1mo" },
      ],
    },
  });

  const csv = buildAtRiskCsvFromState({ getStateImpl });

  assert.ok(csv.includes("Member Name,Discipline,Coach,Manager,End Date,Days Overdue,Status"));
  assert.ok(csv.includes("Alice,Yoga,CoachA,Mgr1,2024-01-31,10,overdue_1mo"));
});

test("buildAtRiskCsvFromState returns a header-only CSV when there's no payload yet", () => {
  const csv = buildAtRiskCsvFromState({ getStateImpl: () => ({ payload: null }) });

  const lines = csv.trim().split("\r\n");
  assert.equal(lines.length, 1);
});

// --- AtRiskTable.js: exportAtRiskCsv (acceptance criteria) ----------------

test("exportAtRiskCsv builds the CSV via the injected builder", async () => {
  let builderCalled = false;
  const buildCsvImpl = () => {
    builderCalled = true;
    return "Member Name,Discipline,Coach,Manager,End Date,Days Overdue,Status\r\n";
  };

  await exportAtRiskCsv({ buildCsvImpl, triggerDownloadImpl: () => {} });

  assert.equal(builderCalled, true);
});

test("exportAtRiskCsv triggers the download with a Blob of the CSV and the expected filename", async () => {
  let receivedBlob;
  let receivedFilename;
  const buildCsvImpl = () => "a,b,c\r\n";
  const triggerDownloadImpl = (blob, filename) => {
    receivedBlob = blob;
    receivedFilename = filename;
  };

  await exportAtRiskCsv({ buildCsvImpl, triggerDownloadImpl });

  assert.ok(receivedBlob instanceof Blob);
  assert.equal(receivedFilename, "at_risk.csv");
});

test("exportAtRiskCsv propagates a builder failure without triggering a download", async () => {
  let downloadTriggered = false;
  const buildCsvImpl = () => {
    throw new Error("malformed state");
  };
  const triggerDownloadImpl = () => {
    downloadTriggered = true;
  };

  await assert.rejects(() => exportAtRiskCsv({ buildCsvImpl, triggerDownloadImpl }));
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
