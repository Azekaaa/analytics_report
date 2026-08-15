// Client-side aggregation — created for the local-script migration.
//
// The app no longer has a server to re-fetch a filtered dashboard from
// (no HTTP, no localhost, works from a file:// URL). This is a
// straight port of backend/domain/aggregation.py, backend/domain/at_risk.py's
// build_at_risk_list, backend/domain/delta.py's compute_delta, and
// at_risk.py's CSV writer (including its formula-injection
// sanitization) — the same business logic, running entirely offline in
// the browser against the raw processed rows embedded in the generated
// HTML by backend/local/html_generator.py.
//
// PARITY WARNING: this duplicates logic that also exists in Python.
// The Python side still computes the dashboard's *initial* (unfiltered)
// view directly via backend/api/pipeline.py's build_dashboard_payload —
// see backend/local/run.py — so a fresh dashboard's first paint is
// backed by the already-well-tested Python implementation, not this
// one. This module is only exercised once a filter actually changes.
// frontend/tests/aggregation.test.js mirrors the Python test suite's
// fixtures/expected values to catch drift between the two
// implementations.
//
// Row shape: exactly what backend/api/pipeline.py's process_upload_bytes
// returns, JSON-serialized (dates become ISO strings via Python's
// isoformat(), e.g. "2024-01-31T00:00:00" or "2024-01-31").

import { AT_RISK_STATUSES, STATUS_ORDER } from "./constants/status.js";

const NOT_RENEWED_STATUSES = ["due_this_month", "overdue_1mo", "overdue_2mo", "dormant"];
const BREAKDOWN_DIMENSIONS = ["manager", "coach", "discipline"];

// --- date helpers ----------------------------------------------------------
//
// Deliberately string-based (slice + regex), not `new Date(...)`: the
// embedded values are already ISO date/datetime strings, and ISO-8601
// date strings compare correctly with plain string comparison — no
// timezone-conversion pitfalls from parsing into a JS Date.

export function dateOnly(isoString) {
  if (!isoString) {
    return null;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoString));
  if (!match) {
    return null;
  }
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]), iso: match[0] };
}

function compareDateOnly(a, b) {
  if (a.iso < b.iso) return -1;
  if (a.iso > b.iso) return 1;
  return 0;
}

function monthKey(dateOnlyValue) {
  return `${String(dateOnlyValue.year).padStart(4, "0")}-${String(dateOnlyValue.month).padStart(2, "0")}`;
}

// --- filters -----------------------------------------------------------

function matchesFilters(row, filters) {
  if (!filters) {
    return true;
  }
  for (const dimension of ["manager", "coach", "discipline"]) {
    const wanted = filters[dimension];
    if (wanted !== undefined && wanted !== null && wanted !== "" && row[dimension] !== wanted) {
      return false;
    }
  }

  const dateFrom = filters.dateFrom ? dateOnly(filters.dateFrom) : null;
  const dateTo = filters.dateTo ? dateOnly(filters.dateTo) : null;
  if (dateFrom || dateTo) {
    const endDate = dateOnly(row.end_date);
    if (!endDate) {
      return false;
    }
    if (dateFrom && compareDateOnly(endDate, dateFrom) < 0) {
      return false;
    }
    if (dateTo && compareDateOnly(endDate, dateTo) > 0) {
      return false;
    }
  }

  return true;
}

// Mirrors backend/domain/aggregation.py's apply_filters — public for
// the same reason: the KPI/trend/breakdown/at-risk functions below all
// need "what a filter means" to be one shared definition.
export function applyFilters(rows, filters) {
  return rows.filter((row) => matchesFilters(row, filters));
}

// --- KPIs ----------------------------------------------------------------

function isAmountAvailable(rows) {
  return rows.some((row) => Object.prototype.hasOwnProperty.call(row, "amount"));
}

function priorMonth(today) {
  if (today.month === 1) {
    return { year: today.year - 1, month: 12 };
  }
  return { year: today.year, month: today.month - 1 };
}

function isNumericAmount(amount) {
  return typeof amount === "number" && Number.isFinite(amount);
}

function sumAmountForMonth(rows, yearMonth) {
  let total = 0;
  for (const row of rows) {
    if (row.cancelled) {
      continue;
    }
    const saleDate = dateOnly(row.sale_date);
    const amount = row.amount;
    if (!saleDate || !isNumericAmount(amount)) {
      continue;
    }
    if (saleDate.year === yearMonth.year && saleDate.month === yearMonth.month) {
      total += amount;
    }
  }
  return total;
}

// today: { year, month, day } — see dateOnly(). Mirrors
// backend/domain/aggregation.py's compute_kpis.
export function computeKpis(rows, today, filters = null) {
  const filtered = applyFilters(rows, filters);

  const counts = {};
  for (const status of STATUS_ORDER) {
    counts[status] = 0;
  }
  for (const row of filtered) {
    if (row.status in counts) {
      counts[row.status] += 1;
    }
  }

  const renewedCount = counts.renewed;
  const notRenewedCount = NOT_RENEWED_STATUSES.reduce((sum, status) => sum + counts[status], 0);
  const denominator = renewedCount + notRenewedCount;
  const renewalRate = denominator ? renewedCount / denominator : null;

  const revenueAvailable = isAmountAvailable(rows);
  let revenueThisMonth = null;
  let revenuePriorMonth = null;
  if (revenueAvailable) {
    revenueThisMonth = sumAmountForMonth(filtered, { year: today.year, month: today.month });
    revenuePriorMonth = sumAmountForMonth(filtered, priorMonth(today));
  }

  return {
    renewal_rate: renewalRate,
    renewed_count: renewedCount,
    not_renewed_count: notRenewedCount,
    status_counts: { ...counts },
    revenue_available: revenueAvailable,
    revenue_this_month: revenueThisMonth,
    revenue_prior_month: revenuePriorMonth,
  };
}

// --- trends ----------------------------------------------------------------

// Mirrors backend/domain/aggregation.py's compute_trends.
export function computeTrends(rows, filters = null) {
  const filtered = applyFilters(rows, filters);
  const revenueAvailable = isAmountAvailable(rows);

  const renewalBuckets = new Map();
  const revenueBuckets = new Map();

  for (const row of filtered) {
    if (row.cancelled) {
      continue;
    }

    const endDate = dateOnly(row.end_date);
    if (endDate) {
      const key = monthKey(endDate);
      const bucket = renewalBuckets.get(key) || { renewed: 0, notRenewed: 0 };
      if (row.status === "renewed") {
        bucket.renewed += 1;
      } else if (NOT_RENEWED_STATUSES.includes(row.status)) {
        bucket.notRenewed += 1;
      }
      renewalBuckets.set(key, bucket);
    }

    if (revenueAvailable) {
      const saleDate = dateOnly(row.sale_date);
      const amount = row.amount;
      if (saleDate && isNumericAmount(amount)) {
        const key = monthKey(saleDate);
        revenueBuckets.set(key, (revenueBuckets.get(key) || 0) + amount);
      }
    }
  }

  const renewalRateByMonth = [...renewalBuckets.keys()].sort().map((key) => {
    const bucket = renewalBuckets.get(key);
    const total = bucket.renewed + bucket.notRenewed;
    return {
      month: key,
      renewal_rate: total ? bucket.renewed / total : null,
      renewed_count: bucket.renewed,
      total_count: total,
    };
  });

  const revenueByMonth = revenueAvailable
    ? [...revenueBuckets.keys()].sort().map((key) => ({ month: key, revenue: revenueBuckets.get(key) }))
    : null;

  return {
    renewal_rate_by_month: renewalRateByMonth,
    revenue_available: revenueAvailable,
    revenue_by_month: revenueByMonth,
  };
}

// --- breakdowns --------------------------------------------------------

// Mirrors backend/domain/aggregation.py's compute_breakdowns, including
// its "no entry at all for a cancelled-only group" behavior and its
// "null" string-key convention for a blank grouping field (Python's
// json.dumps stringifies a `None` dict key to the literal "null" — the
// initial Python-computed payload already has this shape, so this JS
// recompute must match it exactly for the view not to jump around when
// a filter is applied).
export function computeBreakdowns(rows, filters = null) {
  const filtered = applyFilters(rows, filters);
  const result = {};

  for (const dimension of BREAKDOWN_DIMENSIONS) {
    const groups = new Map();
    for (const row of filtered) {
      if (row.cancelled) {
        continue;
      }
      const key = row[dimension] === undefined ? null : row[dimension];
      const bucket = groups.get(key) || { renewed: 0, notRenewed: 0 };
      if (row.status === "renewed") {
        bucket.renewed += 1;
      } else if (NOT_RENEWED_STATUSES.includes(row.status)) {
        bucket.notRenewed += 1;
      }
      groups.set(key, bucket);
    }

    const breakdown = {};
    for (const [key, bucket] of groups.entries()) {
      const total = bucket.renewed + bucket.notRenewed;
      const stringKey = key === null ? "null" : String(key);
      breakdown[stringKey] = {
        renewal_rate: total ? bucket.renewed / total : null,
        renewed_count: bucket.renewed,
        total_count: total,
      };
    }
    result[`by_${dimension}`] = breakdown;
  }

  return result;
}

// --- at-risk list --------------------------------------------------------

// Mirrors backend/domain/at_risk.py's build_at_risk_list.
export function buildAtRiskList(rows) {
  return rows
    .filter((row) => AT_RISK_STATUSES.includes(row.status))
    .map((row) => ({
      id: row.id ?? null,
      client_id: row.client_id ?? null,
      student_name: row.student_name ?? null,
      discipline: row.discipline ?? null,
      coach: row.coach ?? null,
      manager: row.manager ?? null,
      end_date: row.end_date ?? null,
      days_overdue: row.days_overdue ?? null,
      status: row.status ?? null,
    }));
}

// --- delta -----------------------------------------------------------------

function previousStatusFor(row, previousById, previousByClient) {
  const subscriptionId = row.id;
  if (subscriptionId !== undefined && subscriptionId !== null && previousById.has(subscriptionId)) {
    return previousById.get(subscriptionId).status;
  }
  const clientId = row.client_id;
  if (clientId !== undefined && clientId !== null && previousByClient.has(clientId)) {
    return previousByClient.get(clientId)[0].status;
  }
  return null; // no prior data found at all -> treated as "absent"
}

function memberSummary(row) {
  return {
    id: row.id ?? null,
    client_id: row.client_id ?? null,
    student_name: row.student_name ?? null,
    status: row.status ?? null,
  };
}

// Mirrors backend/domain/delta.py's compute_delta, including its
// id-first/client_id-fallback matching and its "first match wins" for
// a client_id with multiple prior rows.
export function computeDelta(currentRows, previousRows) {
  if (previousRows === null || previousRows === undefined) {
    return { comparison_available: false, newly_renewed: [], newly_at_risk: [] };
  }

  const previousById = new Map();
  const previousByClient = new Map();
  for (const row of previousRows) {
    if (row.cancelled) {
      continue;
    }
    if (row.id !== undefined && row.id !== null) {
      previousById.set(row.id, row);
    }
    if (row.client_id !== undefined && row.client_id !== null) {
      if (!previousByClient.has(row.client_id)) {
        previousByClient.set(row.client_id, []);
      }
      previousByClient.get(row.client_id).push(row);
    }
  }

  const newlyRenewed = [];
  const newlyAtRisk = [];

  for (const row of currentRows) {
    if (row.cancelled) {
      continue;
    }

    const previousStatus = previousStatusFor(row, previousById, previousByClient);
    const currentStatus = row.status;

    const wasAtRisk = NOT_RENEWED_STATUSES.includes(previousStatus);
    const wasRenewedOrAbsent = previousStatus === "renewed" || previousStatus === null;

    if (wasAtRisk && currentStatus === "renewed") {
      newlyRenewed.push(memberSummary(row));
    } else if (wasRenewedOrAbsent && NOT_RENEWED_STATUSES.includes(currentStatus)) {
      newlyAtRisk.push(memberSummary(row));
    }
  }

  return { comparison_available: true, newly_renewed: newlyRenewed, newly_at_risk: newlyAtRisk };
}

// --- full dashboard recompute ---------------------------------------------

// Mirrors backend/api/pipeline.py's build_dashboard_payload — the
// single entry point FilterBar.js calls on every filter change.
export function recomputeDashboard(rows, previousRows, cleaningReport, today, filters = null) {
  const filteredRows = applyFilters(rows, filters);
  const filteredPreviousRows = previousRows === null ? null : applyFilters(previousRows, filters);

  return {
    kpis: computeKpis(rows, today, filters),
    trends: computeTrends(rows, filters),
    breakdowns: computeBreakdowns(rows, filters),
    at_risk: buildAtRiskList(filteredRows),
    delta: computeDelta(filteredRows, filteredPreviousRows),
    cleaning_report: cleaningReport,
  };
}

// --- CSV export (formula-injection sanitized) -----------------------------
//
// SECURITY: mirrors backend/domain/at_risk.py's _sanitize_csv_cell
// exactly (OWASP's standard single-quote-prefix mitigation for CSV/
// Excel formula injection) — this now runs client-side since there's no
// server to ask for a CSV export from.

const CSV_COLUMNS = ["Member Name", "Discipline", "Coach", "Manager", "End Date", "Days Overdue", "Status"];
const FORMULA_TRIGGER_CHARS = new Set(["=", "+", "-", "@"]);

export function sanitizeCsvCell(value) {
  if (value && FORMULA_TRIGGER_CHARS.has(value[0])) {
    return "'" + value;
  }
  return value;
}

function formatEndDateForCsv(value) {
  if (!value) {
    return "";
  }
  return String(value).slice(0, 10); // ISO datetime/date -> just the date part
}

function csvField(value) {
  const str = String(value);
  if (/["\n\r,]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function csvRow(fields) {
  return fields.map(csvField).join(",") + "\r\n";
}

// Mirrors backend/domain/at_risk.py's at_risk_rows_to_csv.
export function atRiskRowsToCsv(atRiskRows) {
  let csv = csvRow(CSV_COLUMNS);
  for (const row of atRiskRows) {
    csv += csvRow([
      sanitizeCsvCell(row.student_name || ""),
      sanitizeCsvCell(row.discipline || ""),
      sanitizeCsvCell(row.coach || ""),
      sanitizeCsvCell(row.manager || ""),
      formatEndDateForCsv(row.end_date),
      row.days_overdue !== null && row.days_overdue !== undefined ? row.days_overdue : "",
      row.status || "",
    ]);
  }
  return csv;
}
