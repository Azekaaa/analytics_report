// DEVIATION (T1, see /DEVIATIONS.md): no Jest/React Testing
// Library/Vitest is installed (no npm registry access). Uses Node's
// built-in `node:test` + `node:assert` instead.
//
// There is also no DOM implementation (no jsdom) in this sandbox, so
// these tests exercise the DOM-free pure functions from app.js/client.js
// with a mocked `fetch`, rather than rendering into a real `document`.
// See DEVIATIONS.md for what this does and doesn't verify.

import test from "node:test";
import assert from "node:assert/strict";
import { checkHealth, fetchDashboard, uploadFile } from "../src/api/client.js";
import { formatHealthStatus, formatHealthError } from "../src/app.js";

test("checkHealth resolves with the parsed JSON body on success", async () => {
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ status: "ok" }),
  });

  const result = await checkHealth(mockFetch);

  assert.deepEqual(result, { status: "ok" });
});

test("checkHealth throws when the response is not ok", async () => {
  const mockFetch = async () => ({
    ok: false,
    status: 500,
    json: async () => ({}),
  });

  await assert.rejects(() => checkHealth(mockFetch), /Health check failed with status 500/);
});

test("uploadFile posts multipart form data and returns the parsed dashboard payload", async () => {
  let receivedUrl;
  let receivedOptions;
  const mockFetch = async (url, options) => {
    receivedUrl = url;
    receivedOptions = options;
    return {
      ok: true,
      status: 200,
      json: async () => ({ kpis: { renewal_rate: 0.5 } }),
    };
  };
  const file = new File(["fake-xlsx-bytes"], "sample.xlsx");

  const result = await uploadFile(file, mockFetch);

  assert.deepEqual(result, { kpis: { renewal_rate: 0.5 } });
  assert.equal(receivedUrl, "/upload");
  assert.equal(receivedOptions.method, "POST");
  assert.ok(receivedOptions.body instanceof FormData);
});

test("uploadFile raises a validation-typed error on HTTP 422", async () => {
  const mockFetch = async () => ({
    ok: false,
    status: 422,
    json: async () => ({ detail: "Missing required columns", missing_columns: ["Дата окончания"] }),
  });
  const file = new File(["fake-xlsx-bytes"], "sample.xlsx");

  await assert.rejects(
    () => uploadFile(file, mockFetch),
    (error) => {
      assert.equal(error.type, "validation");
      assert.deepEqual(error.missingColumns, ["Дата окончания"]);
      return true;
    }
  );
});

test("uploadFile raises a generic-typed error on other failure statuses", async () => {
  const mockFetch = async () => ({
    ok: false,
    status: 500,
    json: async () => ({ detail: "Internal error" }),
  });
  const file = new File(["fake-xlsx-bytes"], "sample.xlsx");

  await assert.rejects(
    () => uploadFile(file, mockFetch),
    (error) => {
      assert.equal(error.type, "generic");
      return true;
    }
  );
});

test("uploadFile raises a generic-typed error when the network request itself fails", async () => {
  const mockFetch = async () => {
    throw new Error("network down");
  };
  const file = new File(["fake-xlsx-bytes"], "sample.xlsx");

  await assert.rejects(
    () => uploadFile(file, mockFetch),
    (error) => {
      assert.equal(error.type, "generic");
      return true;
    }
  );
});

test("fetchDashboard builds a query-string-free URL when no filters are set", async () => {
  let receivedUrl;
  const mockFetch = async (url) => {
    receivedUrl = url;
    return { ok: true, status: 200, json: async () => ({ kpis: {} }) };
  };

  await fetchDashboard({}, mockFetch);

  assert.equal(receivedUrl, "/dashboard");
});

test("fetchDashboard builds correct query params from the filters object", async () => {
  let receivedUrl;
  const mockFetch = async (url) => {
    receivedUrl = url;
    return { ok: true, status: 200, json: async () => ({ kpis: {} }) };
  };

  await fetchDashboard(
    { manager: "Mgr1", coach: "CoachA", discipline: "Yoga", dateFrom: "2024-01-01", dateTo: "2024-01-31" },
    mockFetch
  );

  const url = new URL(receivedUrl, "http://localhost");
  assert.equal(url.pathname, "/dashboard");
  assert.equal(url.searchParams.get("manager"), "Mgr1");
  assert.equal(url.searchParams.get("coach"), "CoachA");
  assert.equal(url.searchParams.get("discipline"), "Yoga");
  assert.equal(url.searchParams.get("date_from"), "2024-01-01");
  assert.equal(url.searchParams.get("date_to"), "2024-01-31");
});

test("fetchDashboard returns the parsed payload on success", async () => {
  const mockFetch = async () => ({ ok: true, status: 200, json: async () => ({ kpis: { renewal_rate: 0.5 } }) });

  const result = await fetchDashboard({}, mockFetch);

  assert.deepEqual(result, { kpis: { renewal_rate: 0.5 } });
});

test("fetchDashboard raises a generic-typed error on a failure status", async () => {
  const mockFetch = async () => ({ ok: false, status: 500, json: async () => ({ detail: "boom" }) });

  await assert.rejects(
    () => fetchDashboard({}, mockFetch),
    (error) => {
      assert.equal(error.type, "generic");
      return true;
    }
  );
});

test("fetchDashboard raises a generic-typed error when the network request itself fails", async () => {
  const mockFetch = async () => {
    throw new Error("network down");
  };

  await assert.rejects(
    () => fetchDashboard({}, mockFetch),
    (error) => {
      assert.equal(error.type, "generic");
      return true;
    }
  );
});

test("formatHealthStatus renders the status text from a successful payload", () => {
  assert.equal(formatHealthStatus({ status: "ok" }), "Backend status: ok");
});

test("formatHealthStatus falls back to 'unknown' for missing/invalid data", () => {
  assert.equal(formatHealthStatus(null), "Backend status: unknown");
  assert.equal(formatHealthStatus({}), "Backend status: unknown");
});

test("formatHealthError renders the error message", () => {
  assert.equal(
    formatHealthError(new Error("Health check failed with status 500")),
    "Backend status: unreachable (Health check failed with status 500)"
  );
});
