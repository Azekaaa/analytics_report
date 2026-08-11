// DEVIATION (T1, see /DEVIATIONS.md): plain fetch wrapper, no React
// Query / axios / bundler-provided env vars. `fetchImpl` and `baseUrl`
// are injectable purely so this can be unit-tested under Node with
// `node:test` (mocked fetch) instead of a real network call or browser.
//
// This file's path matches what later tickets (e.g. T12) already name
// as `frontend/src/api/client.js`, so future upload/dashboard calls get
// added here rather than requiring a rename.

export async function checkHealth(fetchImpl = fetch, baseUrl = "") {
  const response = await fetchImpl(`${baseUrl}/health`);
  if (!response.ok) {
    throw new Error(`Health check failed with status ${response.status}`);
  }
  return response.json();
}

// T12: upload a .xlsx file to the backend. Uses the browser's native
// `FormData` to build the multipart body — unlike the backend (which
// had no HTTP client to lean on and had to hand-roll a parser), the
// browser already knows how to encode multipart/form-data correctly,
// so there's nothing to reimplement here.
//
// Two distinct failure shapes the caller (UploadPanel) needs to tell
// apart, both raised as a thrown `Error` with an added `.type`:
// - `"validation"` (HTTP 422): the file was readable but missing
//   required columns (T3). `.missingColumns` carries the list.
// - `"generic"`: anything else — network failure, 500, etc.
export async function uploadFile(file, fetchImpl = fetch, baseUrl = "") {
  const formData = new FormData();
  formData.append("file", file);

  let response;
  try {
    response = await fetchImpl(`${baseUrl}/upload`, { method: "POST", body: formData });
  } catch (networkError) {
    const error = new Error(`Upload failed: ${networkError.message}`);
    error.type = "generic";
    throw error;
  }

  const data = await response.json();

  if (response.status === 422) {
    const error = new Error(data.detail || "Missing required columns");
    error.type = "validation";
    error.missingColumns = data.missing_columns || [];
    throw error;
  }

  if (!response.ok) {
    const error = new Error(data.detail || `Upload failed with status ${response.status}`);
    error.type = "generic";
    throw error;
  }

  return data;
}

// T19/T20: shared filter -> query-string mapping. Extracted here
// rather than duplicated a third time — fetchDashboard (T19) already
// had this logic once, and the export endpoint (T20) needs the exact
// same manager/coach/discipline/date_from/date_to mapping.
function buildFilterQueryString(filters) {
  const params = new URLSearchParams();
  if (filters.manager) params.set("manager", filters.manager);
  if (filters.coach) params.set("coach", filters.coach);
  if (filters.discipline) params.set("discipline", filters.discipline);
  if (filters.dateFrom) params.set("date_from", filters.dateFrom);
  if (filters.dateTo) params.set("date_to", filters.dateTo);
  const query = params.toString();
  return query ? `?${query}` : "";
}

// T19: fetch the dashboard payload with optional filters applied,
// matching the backend's query param names (T10's `parse_filters`):
// manager, coach, discipline, date_from, date_to. `filters` uses the
// UI-facing camelCase names (`dateFrom`/`dateTo`) so FilterBar doesn't
// need to know the wire format.
export async function fetchDashboard(filters = {}, fetchImpl = fetch, baseUrl = "") {
  const url = `${baseUrl}/dashboard${buildFilterQueryString(filters)}`;

  let response;
  try {
    response = await fetchImpl(url);
  } catch (networkError) {
    const error = new Error(`Dashboard fetch failed: ${networkError.message}`);
    error.type = "generic";
    throw error;
  }

  const data = await response.json();

  if (!response.ok) {
    const error = new Error(data.detail || `Dashboard fetch failed with status ${response.status}`);
    error.type = "generic";
    throw error;
  }

  return data;
}

// T20: fetch the at-risk CSV export (T11) with the same filters as the
// dashboard. Returns a `Blob` — the caller (AtRiskTable.js) turns that
// into an actual browser download; this function only knows how to
// fetch the bytes.
export async function fetchAtRiskExportCsv(filters = {}, fetchImpl = fetch, baseUrl = "") {
  const url = `${baseUrl}/at-risk/export${buildFilterQueryString(filters)}`;

  let response;
  try {
    response = await fetchImpl(url);
  } catch (networkError) {
    const error = new Error(`Export failed: ${networkError.message}`);
    error.type = "generic";
    throw error;
  }

  if (!response.ok) {
    const error = new Error(`Export failed with status ${response.status}`);
    error.type = "generic";
    throw error;
  }

  return response.blob();
}
