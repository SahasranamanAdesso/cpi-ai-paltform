/*
 * <cpi-iflow-viewer>: read-only iFlow diagram viewer for iFlow Studio.
 *
 * Adapted from the cpi-ai-viewer project's reference ui/iflow-viewer.js.
 * Shows the rearranged iFlow SVG the server returns (see srv/lib/iflow-viewer),
 * with zoom, drag-to-pan, node selection with floating details card, and .iflw XML tab.
 *
 * Loaded as a UI5 module so the controller can require it:
 *   sap.ui.require(["iflowstudio/lib/iflow-viewer"], ...)
 * Usage in markup:  <cpi-iflow-viewer></cpi-iflow-viewer>
 *   element.setPreview({ name, svg, snapshot, xml })
 */
sap.ui.define([], function () {
    "use strict";

    const ZOOM_MIN = 0.3;
    const ZOOM_MAX = 2.5;
    const DRAG_THRESHOLD = 4; // px; less than this counts as a click, not a pan

    // The flow the page should show; each viewer adopts it when it connects
    let currentPreview = null;

    const KIND_LABELS = {
        pool: "Integration Process",
        lip: "Local Integration Process",
        exsub: "Exception Subprocess",
        participant: "Participant",
        activity: "Step",
        gateway: "Router / Gateway",
        start: "Start Event",
        end: "End Event",
        event: "Intermediate Event",
        sequence: "Sequence Flow",
        message: "Message Flow"
    };

    class CpiIflowViewerElement extends HTMLElement {

        constructor() {
            super();
            this.attachShadow({ mode: "open" });
            this._preview = null;
            this._tab = "diagram";
            this._zoom = 1;
            this._selectedId = null;
            this._detailsOpen = true;
            this._drag = null;

            this.shadowRoot.innerHTML = `
                <style>
                    :host { display: block; font-family: "72", Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #0f172a; }
                    :host([studio="true"]) { height: 100%; }
                    * { box-sizing: border-box; }
                    [hidden] { display: none !important; }
                    .shell { border: 1px solid #e2e8f0; border-radius: 10px; background: #ffffff; overflow: hidden; }
                    :host([studio="true"]) .shell { border: none; border-radius: 0; background: transparent; height: 100%; display: flex; flex-direction: column; }
                    :host([studio="true"]) .bar,
                    :host([studio="true"]) .details,
                    :host([studio="true"]) .meta { display: none !important; }
                    :host([studio="true"]) .body { flex: 1 1 auto; min-height: 0; background: transparent; display: flex; flex-direction: column; }
                    :host([studio="true"]) .viewport { flex: 1 1 auto; height: 100%; min-height: 460px; padding: 28px 28px 150px; background: transparent; }
                    :host([studio="true"]) .viewport.withDetails { padding-right: 28px; }
                    .bar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; padding: 0 14px; min-height: 46px; background: #f8fafc; border-bottom: 1px solid #e2e8f0; }
                    .tabs { display: flex; gap: 4px; align-items: stretch; height: 46px; }
                    .tabBtn {
                        font: inherit;
                        font-size: 13px;
                        font-weight: 500;
                        display: inline-flex;
                        align-items: center;
                        gap: 6px;
                        padding: 0 12px;
                        border: none;
                        border-bottom: 2px solid transparent;
                        border-radius: 0;
                        background: transparent;
                        color: #64748b;
                        cursor: pointer;
                        transition: color 0.15s ease, border-color 0.15s ease;
                    }
                    .tabBtn:hover { color: #0f172a; }
                    .tabBtn.active { color: #2563eb; border-bottom-color: #2563eb; font-weight: 600; }
                    .tabBtn:focus-visible { outline: 2px solid #2563eb; outline-offset: -2px; }
                    .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 6px 0; }
                    .zoomSegmented {
                        display: inline-flex;
                        align-items: center;
                        background: #ffffff;
                        border: 1px solid #e2e8f0;
                        border-radius: 7px;
                        overflow: hidden;
                    }
                    .zoomSegmented button {
                        font: inherit;
                        font-size: 12px;
                        font-weight: 600;
                        padding: 5px 10px;
                        border: none;
                        border-right: 1px solid #e2e8f0;
                        background: #ffffff;
                        color: #334155;
                        cursor: pointer;
                        transition: background 0.15s ease, color 0.15s ease;
                    }
                    .zoomSegmented button:last-child { border-right: none; }
                    .zoomSegmented button:hover { background: #f1f5f9; color: #0f172a; }
                    .zoomSegmented button:focus-visible { outline: 2px solid #2563eb; outline-offset: -2px; }
                    .zoomLabel { font-size: 12px; font-weight: 600; min-width: 48px; text-align: center; font-variant-numeric: tabular-nums; color: #334155; padding: 0 6px; border-right: 1px solid #e2e8f0; }
                    .toggleDetailsBtn {
                        font: inherit;
                        font-size: 12px;
                        font-weight: 600;
                        padding: 5px 10px;
                        border: 1px solid #e2e8f0;
                        border-radius: 7px;
                        background: #ffffff;
                        color: #334155;
                        cursor: pointer;
                    }
                    .toggleDetailsBtn:hover { border-color: #cbd5e1; background: #f8fafc; }
                    .toggleDetailsBtn.active { background: #eff6ff; border-color: #bfdbfe; color: #2563eb; }
                    .body { position: relative; background: #fcfdff; }
                    .viewport {
                        height: 500px;
                        overflow: auto;
                        padding: 24px;
                        background-color: #fcfdff;
                        background-image: radial-gradient(#cbd5e1 1px, transparent 1px);
                        background-size: 18px 18px;
                        cursor: grab;
                    }
                    .viewport.withDetails {
                        padding-right: 284px;
                    }
                    .viewport.dragging { cursor: grabbing; user-select: none; }
                    .viewport svg { display: block; margin: 0 auto; }
                    svg g[data-bpmn-id] { cursor: pointer; }
                    svg g.selected > rect, svg g.selected > polygon, svg g.selected > circle, svg g.selected > path {
                        stroke: #2563eb !important;
                        stroke-width: 2.75 !important;
                        filter: drop-shadow(0 0 6px rgba(37, 99, 235, 0.35));
                    }
                    .details {
                        position: absolute;
                        top: 14px;
                        right: 14px;
                        width: 256px;
                        max-height: calc(100% - 28px);
                        overflow: auto;
                        padding: 12px 14px;
                        font-size: 12px;
                        background: rgba(255, 255, 255, 0.96);
                        backdrop-filter: blur(8px);
                        border: 1px solid #e2e8f0;
                        border-radius: 10px;
                        box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08);
                        z-index: 2;
                    }
                    .detailsHeader { display: flex; align-items: center; justify-content: space-between; margin: 0 0 10px; padding-bottom: 8px; border-bottom: 1px solid #f1f5f9; }
                    .detailsHeader h3 { margin: 0; font-size: 13px; font-weight: 600; color: #0f172a; }
                    .detailsClose {
                        border: none;
                        background: transparent;
                        color: #64748b;
                        font-size: 15px;
                        line-height: 1;
                        padding: 2px 5px;
                        border-radius: 4px;
                        cursor: pointer;
                    }
                    .detailsClose:hover { background: #f1f5f9; color: #0f172a; }
                    .details dl { display: grid; grid-template-columns: auto 1fr; gap: 6px 12px; margin: 0; }
                    .details dt { color: #64748b; font-weight: 500; }
                    .details dd { margin: 0; color: #0f172a; font-weight: 500; word-break: break-word; }
                    .details .hint { margin: 0; color: #64748b; line-height: 1.45; }
                    pre { margin: 0; padding: 14px; max-height: 500px; overflow: auto; background: #0f172a; color: #e2e8f0; font: 12px/1.55 Consolas, "SFMono-Regular", monospace; }
                    .empty { padding: 3rem 1.5rem; text-align: center; color: #64748b; font-size: 13px; }
                    .meta {
                        display: flex;
                        flex-wrap: wrap;
                        justify-content: space-between;
                        gap: 8px;
                        padding: 8px 14px;
                        font-size: 12px;
                        border-top: 1px solid #e2e8f0;
                        background: #f8fafc;
                        color: #475569;
                    }
                    @media (max-width: 768px) {
                        .viewport,
                        .viewport.withDetails { height: 380px; padding: 16px; }
                        .details {
                            position: static;
                            width: auto;
                            max-height: none;
                            border: none;
                            border-top: 1px solid #e2e8f0;
                            border-radius: 0;
                            box-shadow: none;
                        }
                    }
                </style>
                <div class="shell">
                    <div class="bar">
                        <div class="tabs" role="tablist">
                            <button type="button" data-tab="diagram" class="tabBtn active" role="tab" aria-selected="true">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="15" width="6" height="6" rx="1"/><path d="M9 6h4a2 2 0 0 1 2 2v7"/></svg>
                                Rearranged iFlow
                            </button>
                            <button type="button" data-tab="xml" class="tabBtn" role="tab" aria-selected="false">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>
                                .iflw XML
                            </button>
                        </div>
                        <div class="controls" id="zoomGroup">
                            <div class="zoomSegmented">
                                <button type="button" id="zOut" aria-label="Zoom out">&minus;</button>
                                <span id="zLbl" class="zoomLabel" aria-live="polite">100%</span>
                                <button type="button" id="zIn" aria-label="Zoom in">+</button>
                                <button type="button" id="zReset">Reset</button>
                            </div>
                            <button type="button" id="toggleDetails" class="toggleDetailsBtn active" title="Toggle node details panel">Details</button>
                        </div>
                    </div>
                    <div id="diagramPane" class="body">
                        <div id="viewport" class="viewport"></div>
                        <aside id="details" class="details"></aside>
                    </div>
                    <pre id="xmlPane" hidden></pre>
                    <div id="meta" class="meta">No rearranged iFlow loaded yet.</div>
                </div>
            `;

            const root = this.shadowRoot;
            root.querySelectorAll("button[data-tab]").forEach(btn => {
                btn.addEventListener("click", () => {
                    this._tab = btn.dataset.tab;
                    root.querySelectorAll("button[data-tab]").forEach(b => {
                        const isActive = b === btn;
                        b.classList.toggle("active", isActive);
                        b.setAttribute("aria-selected", String(isActive));
                    });
                    this._render();
                });
            });
            root.getElementById("zIn").addEventListener("click", () => this._setZoom(this._zoom * 1.2));
            root.getElementById("zOut").addEventListener("click", () => this._setZoom(this._zoom / 1.2));
            root.getElementById("zReset").addEventListener("click", () => this._setZoom(1));
            root.getElementById("toggleDetails").addEventListener("click", () => {
                this._detailsOpen = !this._detailsOpen;
                this._syncDetailsVisibility();
            });

            const viewport = root.getElementById("viewport");
            viewport.addEventListener("pointerdown", e => this._onPointerDown(e));
            viewport.addEventListener("pointermove", e => this._onPointerMove(e));
            viewport.addEventListener("pointerup", e => this._onPointerUp(e));
            viewport.addEventListener("pointercancel", e => this._onPointerUp(e));
            viewport.addEventListener("wheel", e => {
                if (!e.ctrlKey && !e.metaKey) return;
                e.preventDefault();
                this._setZoom(e.deltaY < 0 ? this._zoom * 1.1 : this._zoom / 1.1);
            }, { passive: false });
        }

        // Called when the element is put on the page. It takes the current
        // preview from the module, so it works whether or not the page
        // renders before or after the controller sets the preview.
        connectedCallback() {
            if (currentPreview && !this._preview) {
                this.setPreview(currentPreview);
            }
        }

        /** @param {{name?: string, svg?: string, snapshot?: object, xml?: string}|null} preview */
        setPreview(preview) {
            this._preview = preview && preview.svg ? preview : null;
            this._selectedId = null;
            this._detailsOpen = true;
            this._render();
        }

        setSelectedId(bpmnId) {
            this._selectedId = bpmnId || null;
            if (this._preview) {
                this._select(this._selectedId, { silent: true });
            }
        }

        _syncDetailsVisibility() {
            const root = this.shadowRoot;
            const panel = root.getElementById("details");
            const viewport = root.getElementById("viewport");
            const btn = root.getElementById("toggleDetails");
            const show = this._detailsOpen && !!this._preview;
            panel.hidden = !show;
            viewport.classList.toggle("withDetails", show);
            btn.classList.toggle("active", this._detailsOpen);
        }

        zoomIn() {
            this._setZoom(this._zoom * 1.2);
        }

        zoomOut() {
            this._setZoom(this._zoom / 1.2);
        }

        resetZoom() {
            this._setZoom(1);
        }

        getZoomPercent() {
            return Math.round(this._zoom * 100);
        }

        _setZoom(value) {
            this._zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value));
            this._applyZoom();
        }

        _applyZoom() {
            const root = this.shadowRoot;
            const zoomPercent = Math.round(this._zoom * 100);
            root.getElementById("zLbl").textContent = `${zoomPercent}%`;
            const svg = root.getElementById("viewport").querySelector("svg");
            if (svg) {
                const vb = svg.viewBox && svg.viewBox.baseVal;
                if (vb && vb.width && vb.height) {
                    svg.setAttribute("width", String(Math.round(vb.width * this._zoom)));
                    svg.setAttribute("height", String(Math.round(vb.height * this._zoom)));
                }
            }
            this.dispatchEvent(new CustomEvent("zoom-change", {
                bubbles: true,
                composed: true,
                detail: { zoomPercent }
            }));
        }

        _onPointerDown(e) {
            if (e.button !== 0) return;
            const viewport = this.shadowRoot.getElementById("viewport");
            this._drag = {
                x: e.clientX,
                y: e.clientY,
                left: viewport.scrollLeft,
                top: viewport.scrollTop,
                moved: false
            };
        }

        _onPointerMove(e) {
            if (!this._drag) return;
            const dx = e.clientX - this._drag.x;
            const dy = e.clientY - this._drag.y;
            if (!this._drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
            if (!this._drag.moved) {
                this._drag.moved = true;
                this.shadowRoot.getElementById("viewport").classList.add("dragging");
            }
            const viewport = this.shadowRoot.getElementById("viewport");
            viewport.scrollLeft = this._drag.left - dx;
            viewport.scrollTop = this._drag.top - dy;
        }

        _onPointerUp(e) {
            const drag = this._drag;
            this._drag = null;
            this.shadowRoot.getElementById("viewport").classList.remove("dragging");
            if (!drag || drag.moved || e.type === "pointercancel") return;

            // A click (not a pan): select the node under the pointer, if any
            const target = e.target instanceof Element ? e.target.closest("g[data-bpmn-id]") : null;
            const id = target ? target.getAttribute("data-bpmn-id") : null;
            if (id) {
                this._detailsOpen = true;
            }
            this._select(id);
        }

        _select(bpmnId, { silent = false } = {}) {
            this._selectedId = bpmnId;
            const root = this.shadowRoot;
            root.querySelectorAll("#viewport g.selected").forEach(g => g.classList.remove("selected"));
            if (bpmnId) {
                root.querySelectorAll("#viewport g[data-bpmn-id]")
                    .forEach(g => {
                        if (g.getAttribute("data-bpmn-id") === bpmnId) g.classList.add("selected");
                    });
            }
            this._syncDetailsVisibility();
            this._renderDetails();
            if (!silent) {
                this.dispatchEvent(new CustomEvent("node-select", {
                    bubbles: true,
                    composed: true,
                    detail: {
                        bpmnId: bpmnId || null,
                        item: this._findItem(bpmnId)
                    }
                }));
            }
        }

        _renderDetails() {
            const root = this.shadowRoot;
            const panel = root.getElementById("details");
            panel.replaceChildren();

            const header = document.createElement("div");
            header.className = "detailsHeader";

            const heading = document.createElement("h3");
            heading.textContent = "Node details";

            const closeBtn = document.createElement("button");
            closeBtn.type = "button";
            closeBtn.className = "detailsClose";
            closeBtn.setAttribute("aria-label", "Hide node details");
            closeBtn.textContent = "×";
            closeBtn.addEventListener("click", () => {
                this._detailsOpen = false;
                this._syncDetailsVisibility();
            });

            header.append(heading, closeBtn);
            panel.appendChild(header);

            const item = this._findItem(this._selectedId);
            if (!item) {
                const hint = document.createElement("p");
                hint.className = "hint";
                hint.textContent = "Select a step, event or flow on the diagram to inspect its properties.";
                panel.appendChild(hint);
                return;
            }

            const rows = [
                ["Type", KIND_LABELS[item.kind] || item.kind],
                ["Name", item.name || "(no name)"],
                ["BPMN id", item.bpmnId]
            ];
            if (item.badge) rows.push(["Adapter / role", item.badge]);
            if (item.adapter) rows.push(["Adapter", item.adapter]);
            if (item.calledProcess) rows.push(["Called process", item.calledProcess]);
            if (item.script) rows.push(["Script", item.script]);
            if (item.width !== undefined) {
                rows.push(["Position", `x ${item.x}, y ${item.y}`]);
                rows.push(["Size", `${item.width} × ${item.height}`]);
            }
            if (item.points) rows.push(["Waypoints", String(item.points.length)]);

            const list = document.createElement("dl");
            for (const [label, value] of rows) {
                const dt = document.createElement("dt");
                dt.textContent = label;
                const dd = document.createElement("dd");
                dd.textContent = value;
                list.append(dt, dd);
            }
            panel.appendChild(list);

            const editBtn = document.createElement("button");
            editBtn.type = "button";
            editBtn.className = "toggleDetailsBtn";
            editBtn.style.marginTop = "10px";
            editBtn.style.width = "100%";
            editBtn.textContent = "Edit in Inspector";
            editBtn.addEventListener("click", () => {
                this.dispatchEvent(new CustomEvent("node-edit", {
                    bubbles: true,
                    composed: true,
                    detail: { bpmnId: item.bpmnId, item }
                }));
            });
            panel.appendChild(editBtn);
        }

        _findItem(bpmnId) {
            if (!bpmnId || !this._preview || !this._preview.snapshot) return null;
            const { shapes = [], edges = [] } = this._preview.snapshot;
            return shapes.find(s => s.bpmnId === bpmnId) || edges.find(e => e.bpmnId === bpmnId) || null;
        }

        _render() {
            const root = this.shadowRoot;
            const isXml = this._tab === "xml";
            root.getElementById("diagramPane").hidden = isXml;
            root.getElementById("xmlPane").hidden = !isXml;
            root.getElementById("zoomGroup").hidden = isXml;

            const viewport = root.getElementById("viewport");
            const meta = root.getElementById("meta");
            const preview = this._preview;

            if (!preview) {
                viewport.innerHTML = `<div class="empty">No diagram preview is available for this flow.</div>`;
                root.getElementById("xmlPane").textContent = "";
                meta.textContent = "No rearranged iFlow loaded yet.";
                this._syncDetailsVisibility();
                return;
            }

            // The SVG comes from the server, which escapes every name it writes
            viewport.innerHTML = preview.svg;
            root.getElementById("xmlPane").textContent = preview.xml || "";

            const snap = preview.snapshot || { shapes: [], edges: [], bounds: {} };
            const b = snap.bounds || {};
            meta.textContent =
                `${preview.name || "iFlow"} · Steps and events: ${snap.shapes.length} · ` +
                `Flows: ${snap.edges.length} · Canvas: ${b.width || 0}×${b.height || 0}px`;

            this._applyZoom();
            if (this._selectedId) this._select(this._selectedId);
            else {
                this._syncDetailsVisibility();
                this._renderDetails();
            }
        }
    }

    if (!customElements.get("cpi-iflow-viewer")) {
        customElements.define("cpi-iflow-viewer", CpiIflowViewerElement);
    }

    return {
        /**
         * Sets the flow shown by every <cpi-iflow-viewer> on the page, and by
         * any element that is added later. Pass null to clear.
         */
        setCurrentPreview(preview) {
            currentPreview = preview && preview.svg ? preview : null;
            document.querySelectorAll("cpi-iflow-viewer").forEach(el => el.setPreview(currentPreview));
        },
        setSelectedNode(bpmnId) {
            document.querySelectorAll("cpi-iflow-viewer").forEach(el => el.setSelectedId(bpmnId));
        },
        zoomIn() {
            document.querySelectorAll("cpi-iflow-viewer").forEach(el => el.zoomIn());
        },
        zoomOut() {
            document.querySelectorAll("cpi-iflow-viewer").forEach(el => el.zoomOut());
        },
        resetZoom() {
            document.querySelectorAll("cpi-iflow-viewer").forEach(el => el.resetZoom());
        }
    };
});
