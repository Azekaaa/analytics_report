# Subscription Renewal Analytics — Spec

> **Note on delivery mechanism (added post-implementation — see
> `DEVIATIONS.md`'s "Local-script migration" section for the full
> rationale):** §7 below describes a shared-link, drag-and-drop upload
> UX. Per an explicit, approved architecture change made after this
> spec's original implementation, the actual delivery mechanism is a
> local script (`run.bat`/`run.py`) that generates a self-contained
> HTML dashboard — no server, no shared link, no in-browser upload.
> Every other functional requirement in this document — data source,
> renewal logic, status model, metrics, filters, edge cases, day-over-
> day comparison — is implemented as specified below, unchanged. The
> rest of this document is preserved exactly as originally provided.

## 1. Purpose

A web dashboard for a sports centre owner/manager to track subscription
renewal performance: overall renewal rates, revenue trends, at-risk members
needing follow-up, and per-manager/coach/discipline breakdowns. Data source
is a daily Excel export from Bitrix (CRM). No backend database — the app
works directly off uploaded files, with lightweight file-based storage of
"yesterday's" upload to support day-over-day comparison.

## 2. Data Source

**Input:** Excel file exported daily from Bitrix, covering ~24 months of
subscription history. One row per subscription **instance** — a renewal
creates a *new* row with a new subscription ID, rather than updating an
existing row. Historical rows remain in the file.

**Expected columns** (per the process diagram provided):

| Column | Field | Notes |
|---|---|---|
| ID | Subscription/deal ID | Unique per subscription instance, changes on renewal |
| No | Sequence/deal number | |
| Client ID | Member identifier | **Stable across a member's renewals** — this is the join key |
| Дата продажи | Sale date | |
| Дата начала | Subscription start date | |
| Дата окончания | Subscription end date | Expiry — the basis for status calculation |
| Обуч-ся | Trainee/student name | |
| Тренер | Coach | Filterable dimension |
| Напр-ие | Discipline/sport | Filterable dimension |
| Ответств-й | Responsible manager | Filterable dimension, basis for manager breakdown |

Open item: confirm the exact Client ID column name/position in the real
export (not fully visible in the diagram) during implementation — first
build step should be parsing a real sample file to confirm column mapping.

**Family/group memberships:** each family member has their own row under
the same responsible manager; treated as fully independent subscriptions
for all analytics.

## 3. Renewal Detection Logic

For each member (grouped by Client ID):

1. Sort all of that member's subscription rows by start date.
2. For each subscription, look for a *next* subscription belonging to the
   same member whose start date falls within a defined window of this
   subscription's end date.
3. A subscription counts as **Renewed** if the next subscription starts
   no more than **7 days after** this subscription's end date (grace
   window). This includes renewals made *before* expiry.
4. If no qualifying next subscription exists yet, status depends on how
   much time has elapsed since expiry (see status model below).

**Cancelled/refunded subscriptions:** if identifiable via a status/field in
the export, tagged as **Cancelled** and excluded from renewal-rate
calculations entirely (not counted as churn, not counted as renewed).
Needs confirmation of how cancellations appear in the real export — this
is a follow-up item once a sample file is available.

## 4. Status Model

Every non-cancelled subscription is classified into exactly one bucket,
based on days between its end date and "today" (the date of the uploaded
file), unless it already renewed (see above):

| Status | Color | Condition |
|---|---|---|
| Renewed | 🟢 Green | Next subscription started within 7 days of this one's end date |
| Due this month | 🔵 Blue | Not yet renewed; end date falls within the current calendar month |
| Not renewed ≥1 month | 🟠 Orange | Not yet renewed; 1–2 months past end date |
| Not renewed ≥2 months | 🔴 Red | Not yet renewed; 2+ months past end date |
| Cancelled | ⚪ Gray | Explicitly cancelled/refunded — excluded from renewal-rate math |

This mirrors the n0/n1/n2/n3 bucket model in the provided diagram.

## 5. Core Metrics & Views

**Top-level KPIs**
- Overall renewal rate (renewed / (renewed + not-renewed), cancelled excluded)
- Revenue this month vs. prior months (trend line)
- Count of members in each status bucket

**Charts**
- Renewal rate over time (monthly trend line)
- Revenue trend over time
- Status bucket breakdown (stacked bar or donut)
- Renewal rate by responsible manager (bar chart, for accountability/comparison)
- Renewal rate by discipline and by coach

**Filters** (apply across all views)
- Responsible manager
- Coach
- Discipline/sport
- Date range

**At-risk member list (actionable table)**
- One row per at-risk subscription (Blue/Orange/Red buckets)
- Columns: member name, plan/discipline, coach, responsible manager, end
  date, days overdue, status
- Sortable, filterable by the same dimensions above
- Purpose: staff use this directly to decide who to call

## 6. Day-over-Day Comparison

Since there's no persistent database, the app retains only the **most
recent previous upload** (stored as a file on disk/server, not a full
history DB) to diff against today's upload:

- Detect newly renewed members (moved from an at-risk bucket to Renewed)
- Detect newly at-risk members (crossed into Blue/Orange/Red since
  yesterday)
- Surface these deltas prominently ("5 members renewed since yesterday,"
  "3 members newly overdue")

If no previous upload exists (first run, or file was cleared), the app
simply computes fresh status from the current file with no delta view.

## 7. UX Flow

1. Manager opens the dashboard (shared link, no login — single
   location/small staff, low sensitivity data).
2. Uploads today's Bitrix Excel export via a simple drag-and-drop/file
   picker.
3. App parses the file, computes statuses, and displays:
   - KPI summary at top
   - Charts (renewal trend, revenue trend, by-manager/coach/discipline)
   - At-risk member table below, with filters
   - "Since yesterday" delta callout if a previous file exists
4. Manager can filter by manager/coach/discipline/date range; all charts
   and the table update together.
5. Manager can export the at-risk list (e.g. to CSV) for calling members.

## 8. Edge Cases

- **Missing/malformed rows:** skip rows with missing Client ID, start
  date, or end date; surface a count of skipped rows so data-quality
  issues aren't silently hidden.
- **Duplicate rows** (same subscription ID appearing twice): de-duplicate
  by ID before processing.
- **Member with multiple overlapping active subscriptions:** possible with
  family/group or add-on plans — treat each independently rather than
  trying to merge them.
- **Renewal that changes plan type/discipline:** still counts as a
  renewal for status purposes even if the new subscription is a
  different plan.
- **First-ever upload / no prior file:** disable delta view gracefully.
- **File format drift** (Bitrix changes export columns): validate expected
  columns on upload and show a clear error rather than failing silently
  or miscomputing.
- **Very old rows** (older than the 24-month window, or a member with a
  long-lapsed subscription with no recent renewal): still classified Red,
  but consider a secondary "dormant/very old" cutoff so ancient churned
  members don't clutter the "needs a call today" list — flagged as a
  tuning parameter to revisit once real data is seen.

## 9. Tradeoffs & Open Decisions

| Decision | Choice made | Tradeoff |
|---|---|---|
| No persistent database | Confirmed | Simpler to build/host; loses long-term historical trend accuracy beyond what's in the 24-month export + the one retained "yesterday" file. If historical trend charts turn out to need more precision than the raw export gives, this would need revisiting. |
| Day-over-day diffing | Store only the single most recent prior file | Enables "what changed since yesterday" without a full DB, but if the dashboard is skipped for a few days, deltas span a wider gap than a day. |
| Grace window for renewal | 7 days | Reduces false "not renewed" flags for members who renew a few days late; may need tuning once real behavior is observed. |
| Access control | None (shared link) | Simple for a small team; revisit if data sensitivity or staff turnover becomes a concern. |
| Cancellations | Separate status, excluded from rate math | Keeps renewal rate meaningful; depends on cancellations being reliably identifiable in the export — needs validation against a real file. |

## 10. Open Items Before Build

1. Get a real (anonymized) sample Bitrix export to confirm exact column
   names/positions, and how cancellations/refunds are represented.
2. Confirm whether "Client ID" as a stable cross-row identifier actually
   exists in the export, or whether name-matching/fuzzy-matching is
   needed as a fallback.
3. Decide on the "dormant/very old" cutoff mentioned in Edge Cases once
   real data distribution is visible.
