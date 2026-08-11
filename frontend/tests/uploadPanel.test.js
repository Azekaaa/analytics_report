// Tests for frontend/src/components/UploadPanel.js — T12.
//
// mountUploadPanel itself touches real DOM APIs (querySelector, drag
// events) that aren't available under Node (no jsdom in this sandbox —
// see /DEVIATIONS.md). These tests instead exercise the DOM-free logic
// it's built from: isXlsxFile, describeUploadError, renderStatus (which
// only needs an object with a `.textContent` property, not a real
// element), and handleFileSelected (with injected fakes instead of the
// real network call and the real shared store).

import test from "node:test";
import assert from "node:assert/strict";
import {
  describeUploadError,
  handleFileSelected,
  isXlsxFile,
  renderStatus,
  statusClassName,
} from "../src/components/UploadPanel.js";
import { _resetForTests, getState, subscribe } from "../src/state/dashboardState.js";

test("statusClassName gives validation and generic errors visually distinct classes", () => {
  const validationClass = statusClassName({ status: "error", error: { type: "validation" } });
  const genericClass = statusClassName({ status: "error", error: { type: "generic" } });

  assert.equal(validationClass, "upload-status-error-validation");
  assert.equal(genericClass, "upload-status-error-generic");
  assert.notEqual(validationClass, genericClass);
});

test("statusClassName is empty for non-error states", () => {
  assert.equal(statusClassName({ status: "idle" }), "");
  assert.equal(statusClassName({ status: "loading" }), "");
  assert.equal(statusClassName({ status: "loaded" }), "");
});

test("renderStatus applies the validation-error class to the element", () => {
  const fakeElement = { textContent: "", className: "" };
  renderStatus(fakeElement, { status: "error", error: { type: "validation", missingColumns: ["ID"] } });
  assert.ok(fakeElement.className.includes("upload-status-error-validation"));
});

test("renderStatus applies the generic-error class to the element, distinct from validation", () => {
  const fakeElement = { textContent: "", className: "" };
  renderStatus(fakeElement, { status: "error", error: { type: "generic", message: "boom" } });
  assert.ok(fakeElement.className.includes("upload-status-error-generic"));
  assert.ok(!fakeElement.className.includes("upload-status-error-validation"));
});

test("renderStatus applies no error class for a successful upload", () => {
  const fakeElement = { textContent: "", className: "" };
  renderStatus(fakeElement, { status: "loaded", payload: {}, error: null });
  assert.ok(!fakeElement.className.includes("upload-status-error"));
});

test("isXlsxFile accepts a file named with a .xlsx extension", () => {
  assert.equal(isXlsxFile({ name: "export.xlsx" }), true);
  assert.equal(isXlsxFile({ name: "EXPORT.XLSX" }), true);
});

test("isXlsxFile rejects other extensions and missing files", () => {
  assert.equal(isXlsxFile({ name: "export.csv" }), false);
  assert.equal(isXlsxFile({ name: "export" }), false);
  assert.equal(isXlsxFile(null), false);
  assert.equal(isXlsxFile(undefined), false);
});

test("describeUploadError formats a validation error with the missing columns", () => {
  const message = describeUploadError({
    type: "validation",
    missingColumns: ["Дата окончания", "Client ID"],
  });
  assert.equal(message, "Missing required columns: Дата окончания, Client ID");
});

test("describeUploadError formats a generic error using its message", () => {
  const message = describeUploadError({ type: "generic", message: "Please choose a .xlsx file." });
  assert.equal(message, "Please choose a .xlsx file.");
});

test("describeUploadError returns an empty string for no error", () => {
  assert.equal(describeUploadError(null), "");
});

test("renderStatus sets loading text on a plain object with textContent", () => {
  const fakeElement = { textContent: "" };
  renderStatus(fakeElement, { status: "loading", payload: null, error: null });
  assert.equal(fakeElement.textContent, "Uploading…");
});

test("renderStatus renders the validation error message", () => {
  const fakeElement = { textContent: "" };
  renderStatus(fakeElement, {
    status: "error",
    error: { type: "validation", missingColumns: ["Client ID"] },
  });
  assert.equal(fakeElement.textContent, "Missing required columns: Client ID");
});

test("renderStatus clears text for idle state", () => {
  const fakeElement = { textContent: "leftover" };
  renderStatus(fakeElement, { status: "idle", payload: null, error: null });
  assert.equal(fakeElement.textContent, "");
});

test("handleFileSelected rejects a non-.xlsx file before calling the upload API", async () => {
  let uploadCalled = false;
  const setStateCalls = [];

  await handleFileSelected(
    { name: "export.csv" },
    {
      uploadFileImpl: async () => {
        uploadCalled = true;
        return {};
      },
      setStateImpl: (partial) => setStateCalls.push(partial),
    }
  );

  assert.equal(uploadCalled, false);
  assert.equal(setStateCalls.length, 1);
  assert.equal(setStateCalls[0].status, "error");
  assert.equal(setStateCalls[0].error.type, "generic");
});

test("handleFileSelected uploads a valid file and updates state with the payload", async () => {
  const setStateCalls = [];
  const fakePayload = { kpis: { renewal_rate: 0.5 } };

  await handleFileSelected(
    { name: "export.xlsx" },
    {
      uploadFileImpl: async () => fakePayload,
      setStateImpl: (partial) => setStateCalls.push(partial),
    }
  );

  assert.equal(setStateCalls[0].status, "loading");
  assert.equal(setStateCalls[1].status, "loaded");
  assert.deepEqual(setStateCalls[1].payload, fakePayload);
});

test("handleFileSelected populates the REAL shared app state on success", async () => {
  // Unlike the tests above (which inject a fake setState), this one
  // uses the actual store — directly covering T12's acceptance
  // criterion: "populates shared app state ... verified via a test
  // reading the state container after a mocked upload response."
  _resetForTests();
  const fakePayload = { kpis: { renewal_rate: 0.75 } };

  await handleFileSelected(
    { name: "export.xlsx" },
    { uploadFileImpl: async () => fakePayload }
  );

  assert.equal(getState().status, "loaded");
  assert.deepEqual(getState().payload, fakePayload);
});

test("handleFileSelected on a 422 sets a validation error others (T13-T18) can render", async () => {
  _resetForTests();
  const validationError = new Error("Missing required columns");
  validationError.type = "validation";
  validationError.missingColumns = ["Дата окончания"];

  await handleFileSelected(
    { name: "export.xlsx" },
    {
      uploadFileImpl: async () => {
        throw validationError;
      },
    }
  );

  assert.equal(getState().status, "error");
  assert.deepEqual(getState().error, { type: "validation", missingColumns: ["Дата окончания"] });
  assert.equal(describeUploadError(getState().error), "Missing required columns: Дата окончания");
});

test("a subscriber sees the loading state before the loaded state, in order", async () => {
  _resetForTests();
  const seenStatuses = [];
  const unsubscribe = subscribe((state) => seenStatuses.push(state.status));

  await handleFileSelected(
    { name: "export.xlsx" },
    { uploadFileImpl: async () => ({ kpis: {} }) }
  );

  assert.deepEqual(seenStatuses, ["loading", "loaded"]);
  unsubscribe();
});
