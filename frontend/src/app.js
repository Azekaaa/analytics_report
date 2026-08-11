// DEVIATION (T1, see /DEVIATIONS.md): no React component tree — this is
// vanilla JS. The logic that decides *what to display* is written as
// plain, DOM-free functions (`formatHealthStatus`, `formatHealthError`)
// so it can be unit-tested with Node's built-in `node:test`, which has
// no DOM implementation available. Only `mount()` below touches the
// DOM, and it's guarded to no-op when imported outside a browser (e.g.
// by the test file).

import { checkHealth } from "./api/client.js";
import { mountDashboard } from "./pages/Dashboard.js";

export function formatHealthStatus(data) {
  if (!data || typeof data.status !== "string") {
    return "Backend status: unknown";
  }
  return `Backend status: ${data.status}`;
}

export function formatHealthError(error) {
  return `Backend status: unreachable (${error.message})`;
}

function mount() {
  const statusEl = document.getElementById("health-status");
  checkHealth()
    .then((data) => {
      statusEl.textContent = formatHealthStatus(data);
    })
    .catch((error) => {
      statusEl.textContent = formatHealthError(error);
    });

  // T18: assemble the actual dashboard page into #dashboard-root.
  mountDashboard(document.getElementById("dashboard-root"));
}

// Guarded: this module is imported by frontend/tests/client.test.js
// under plain Node, where `document` does not exist.
if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount);
  } else {
    mount();
  }
}
