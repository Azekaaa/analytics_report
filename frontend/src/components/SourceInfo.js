// SourceInfo — created for the local-script migration, replaces
// UploadPanel.js.
//
// Live in-browser upload/re-upload is gone by design (approved
// architecture decision): a static file:// HTML page cannot invoke
// Python. Changing the input file is now: replace the file at the
// expected local path, then re-run run.bat — a new dashboard opens.
// This component just displays which file was actually processed and
// when, so the generated page is honest about its own provenance
// instead of silently pretending to be a live app.

import { getState, subscribe } from "../state/dashboardState.js";
import { escapeHtml } from "../utils/html.js";

export function renderSourceInfoHtml(sourceInfo) {
  if (!sourceInfo) {
    return "";
  }
  const fileName = escapeHtml(sourceInfo.fileName || "unknown file");
  const generatedAt = escapeHtml(sourceInfo.generatedAt || "");
  return `
    <div class="source-info">
      Generated from <strong>${fileName}</strong>${generatedAt ? ` on ${generatedAt}` : ""}.
      To process a different file, replace it at the input path and re-run <code>run.bat</code>.
    </div>
  `;
}

export function mountSourceInfo(container) {
  const render = (state) => {
    container.innerHTML = renderSourceInfoHtml(state.sourceInfo);
  };
  subscribe(render);
  render(getState());
}
