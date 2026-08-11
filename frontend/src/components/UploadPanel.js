// UploadPanel — T12.
//
// DEVIATION (see /DEVIATIONS.md): no React, so this is a "component" in
// name only — a module exporting a `mountUploadPanel(container)` that
// wires up plain DOM elements, plus a handful of DOM-free functions
// (`isXlsxFile`, `describeUploadError`, `handleFileSelected`,
// `renderStatus`) that carry the actual logic and are unit-testable
// under Node without a real browser/DOM.
//
// `mountUploadPanel` itself is not called anywhere yet — T18 (dashboard
// page composition) is what assembles this into the actual page. This
// file only builds the component; T18 wires it in.

import { uploadFile } from "../api/client.js";
import { DEFAULT_FILTERS, deriveFilterOptions, getState, setState, subscribe } from "../state/dashboardState.js";

export function isXlsxFile(file) {
  return Boolean(file) && typeof file.name === "string" && file.name.toLowerCase().endsWith(".xlsx");
}

export function describeUploadError(error) {
  if (!error) {
    return "";
  }
  if (error.type === "validation") {
    const columns = (error.missingColumns || []).join(", ");
    return `Missing required columns: ${columns}`;
  }
  return error.message || "Upload failed. Please try again.";
}

// T21: validation errors (missing columns — the file itself needs
// fixing) get a persistent-banner-looking class; generic/transient
// errors (network failure, 5xx — often just needs a retry) get a
// smaller, toast-looking class. See frontend/style.css for the actual
// visual styling behind these class names.
export function statusClassName(state) {
  if (state.status !== "error" || !state.error) {
    return "";
  }
  return state.error.type === "validation" ? "upload-status-error-validation" : "upload-status-error-generic";
}

// Renders the current app state onto a status element. Takes a plain
// object with `.textContent`/`.className` properties rather than
// requiring a real DOM node — a genuine `HTMLElement` satisfies this,
// but so does a bare `{ textContent: "", className: "" }` object,
// which is how this gets unit-tested under Node with no DOM available.
export function renderStatus(statusEl, state) {
  statusEl.className = `upload-status ${statusClassName(state)}`.trim();
  if (state.status === "loading") {
    statusEl.textContent = "Uploading…";
  } else if (state.status === "error") {
    statusEl.textContent = describeUploadError(state.error);
  } else if (state.status === "loaded") {
    statusEl.textContent = "Upload complete.";
  } else {
    statusEl.textContent = "";
  }
}

// Core upload flow, independent of how the file was selected (click,
// drag-drop, or a test calling this directly). Rejects a non-.xlsx file
// before ever calling the upload API. `deps` exists so tests can inject
// a mocked `uploadFileImpl`/`setStateImpl` instead of hitting the real
// network or the real shared store.
export async function handleFileSelected(file, deps = {}) {
  const uploadFileImpl = deps.uploadFileImpl || uploadFile;
  const setStateImpl = deps.setStateImpl || setState;

  if (!isXlsxFile(file)) {
    setStateImpl({
      status: "error",
      error: { type: "generic", message: "Please choose a .xlsx file." },
    });
    return;
  }

  setStateImpl({ status: "loading", error: null });

  try {
    const payload = await uploadFileImpl(file);
    // T19: a fresh upload is always unfiltered (uploadFile never sends
    // filter query params) — refresh the dropdown option lists from
    // it, and reset any previously active filter selections, since a
    // new file may not have the same managers/coaches/disciplines as
    // the old one. A filtered /dashboard re-fetch (FilterBar.js) does
    // the opposite: it updates `payload`/`activeFilters` but leaves
    // `filterOptions` untouched.
    setStateImpl({
      status: "loaded",
      payload,
      error: null,
      filterOptions: deriveFilterOptions(payload),
      activeFilters: DEFAULT_FILTERS,
    });
  } catch (error) {
    setStateImpl({
      status: "error",
      error:
        error.type === "validation"
          ? { type: "validation", missingColumns: error.missingColumns || [] }
          : { type: "generic", message: error.message },
    });
  }
}

export function mountUploadPanel(container) {
  container.innerHTML = `
    <div class="upload-panel">
      <div id="upload-dropzone" class="upload-dropzone" tabindex="0" role="button"
           aria-label="Upload subscription export">
        Drag &amp; drop your .xlsx export here, or click to choose a file
      </div>
      <input type="file" id="upload-file-input" accept=".xlsx" hidden />
      <p id="upload-status" class="upload-status"></p>
    </div>
  `;

  const dropzone = container.querySelector("#upload-dropzone");
  const fileInput = container.querySelector("#upload-file-input");
  const statusEl = container.querySelector("#upload-status");

  const onFile = (file) => {
    if (file) {
      handleFileSelected(file);
    }
  };

  dropzone.addEventListener("click", () => fileInput.click());
  dropzone.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      fileInput.click();
    }
  });
  dropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    dropzone.classList.add("dragover");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    dropzone.classList.remove("dragover");
    onFile(event.dataTransfer.files[0]);
  });
  fileInput.addEventListener("change", () => onFile(fileInput.files[0]));

  subscribe((state) => renderStatus(statusEl, state));
  renderStatus(statusEl, getState());
}
