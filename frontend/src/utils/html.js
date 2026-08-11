// Shared HTML-escaping utility — SECURITY FIX (code review follow-up).
//
// Every value that reaches this app's rendering functions from the
// uploaded .xlsx file (member names, manager/coach/discipline names,
// filter dropdown values, etc.) is untrusted: SPEC.md §7 describes a
// shared, no-auth link viewed by multiple staff, so a single malicious
// upload (e.g. a cell containing `<img src=x onerror=...>` as a member
// name) would previously execute in every viewer's browser once
// rendered via `innerHTML` with no escaping applied anywhere.
//
// `escapeHtml` is the single place that mapping happens. Every
// component that interpolates an untrusted string into an
// `innerHTML`-rendered template must run it through this function
// first — see AtRiskTable.js, DimensionBreakdownChart.js, and
// FilterBar.js for the specific fixes this enabled.

const ESCAPE_MAP = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value) {
  if (value === null || value === undefined) {
    return "";
  }
  return String(value).replace(/[&<>"']/g, (char) => ESCAPE_MAP[char]);
}

// For values placed inside an HTML attribute (e.g. `<option value="...">`),
// the same escaping is sufficient — `"` and `'` are both covered above,
// so this is really the same function under a name that makes call sites
// self-documenting about *where* the untrusted value is going.
export const escapeAttribute = escapeHtml;
