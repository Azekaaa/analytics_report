// Single source of truth for status labels/colors/order — frontend.
//
// Consolidates definitions previously duplicated independently across
// AtRiskTable.js, KpiSummary.js, and StatusBreakdownChart.js (code
// review follow-up). Values are unchanged from what those files
// already had — this is a pure de-duplication, not a behavior change.

// Order matches SPEC.md §4's bucket table; "dormant" is T7's optional
// extra bucket (off by default) and sorts after SPEC.md's own buckets.
export const STATUS_ORDER = ["renewed", "due_this_month", "overdue_1mo", "overdue_2mo", "dormant", "cancelled"];

// Blue/Orange/Red (+ dormant) buckets — never "renewed" or "cancelled".
export const AT_RISK_STATUSES = ["due_this_month", "overdue_1mo", "overdue_2mo", "dormant"];

export const STATUS_LABELS = {
  renewed: "Renewed",
  due_this_month: "Due this month",
  overdue_1mo: "Not renewed \u22651mo",
  overdue_2mo: "Not renewed \u22652mo",
  dormant: "Dormant",
  cancelled: "Cancelled",
};

// Colors per SPEC.md §4 (green/blue/orange/red); cancelled is
// deliberately greyed out ("shown separately/greyed" per T15's
// ticket), and dormant (not in SPEC.md's original table) gets a
// neutral color rather than reusing one of the four defined ones.
export const STATUS_COLORS = {
  renewed: "#16a34a",
  due_this_month: "#2563eb",
  overdue_1mo: "#f59e0b",
  overdue_2mo: "#dc2626",
  dormant: "#6b7280",
  cancelled: "#9ca3af",
};
