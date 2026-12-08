/*
 * <cpi-iflow-viewer>: read-only iFlow diagram viewer for iFlow Studio.
 *
 * Adapted from the cpi-ai-viewer project's reference ui/iflow-viewer.js.
 * Shows the rearranged iFlow SVG the server returns (see srv/lib/iflow-viewer),
 * with zoom, drag-to-pan, node selection with details, and the .iflw XML tab.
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
            this._drag = null;

            this.shadowRoot.innerHTML = `
                <style>
                    :host { display: block; font-family: Arial, "Segoe UI", sans-serif; color: #1d2d3e; }
                    * { box-sizing: border-box; }
                    [hidden] { display: none !important; }
                    .shell { border: 1px solid #d9e0e7; border-radius: 8px; background: #fff; overflow: hidden; }
                    .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; padding: 8px 12px; background: #f8fafc; border-bottom: 1px solid #d9e0e7; }
                    .group { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
                    button { font: inherit; font-size: 12px; padding: 5px 10px; border: 1px solid #cfd8e3; border-radius: 5px; background: #fff; color: #1d2d3e; cursor: pointer; font-weight: 600; }
                    button:hover { border-color: #0070f2; }
                    button.active { background: #ebf5ff; border-color: #0070f2; color: #0070f2; }
                    button:focus-visible { outline: 2px solid #0070f2; outline-offset: 2px; }
                    .zoomLabel { font-size: 12px; min-width: 44px; text-align: center; font-variant-numeric: tabular-nums; }
                    .body { display: grid; grid-template-columns: minmax(0, 1fr) 260px; }
                    .body.noDetails { grid-template-columns: minmax(0, 1fr); }
                    .viewport { height: 520px; overflow: auto; background: #fcfcfd; background-image: radial-gradient(#dde3ea 1px, transparent 1px); background-size: 18px 18px; cursor: grab; }
                    .viewport.dragging { cursor: grabbing; user-select: none; }
                    .viewport svg { display: block; margin: 0 auto; }
                    svg g[data-bpmn-id] { cursor: pointer; }
                    svg g.selected > rect, svg g.selected > polygon, svg g.selected > circle, svg g.selected > path { stroke: #0070f2; stroke-width: 3 !important; }
                    .details { border-left: 1px solid #d9e0e7; padding: 12px; font-size: 12px; overflow: auto; max-height: 520px; background: #fafbfc; }
                    .details h3 { margin: 0 0 8px; font-size: 13px; }
                    .details dl { display: grid; grid-template-columns: auto 1fr; gap: 4px 10px; margin: 0; }
                    .details dt { color: #5f6b7a; }
                    .details dd { margin: 0; word-break: break-word; }
                    .details .hint { color: #5f6b7a; }
                    pre { margin: 0; padding: 12px; max-height: 520px; overflow: auto; background: #0f172a; color: #e2e8f0; font: 12px/1.5 Consolas, monospace; }
                    .empty { padding: 2rem; text-align: center; color: #5f6b7a; }
                    .meta { padding: 8px 12px; font-size: 12px; border-top: 1px solid #d9e0e7; background: #fafbfc; color: #354b63; }
                    @media (max-width: 720px) {
                        .body { grid-template-columns: minmax(0, 1fr); }
                        .details { border-left: 0; border-top: 1px solid #d9e0e7; max-height: none; }
                    }
                </style>
                <div class="shell">
                    <div class="bar">
                        <div class="group">
                            <button type="button" data-tab="diagram" class="active">Rearranged iFlow</button>
                            <button type="button" data-tab="xml">.iflw XML</button>
                        </div>
                        <div class="group" id="zoomGroup">
                            <button type="button" id="zOut" aria-label="Zoom out">−</button>
                            <span id="zLbl" class="zoomLabel" aria-live="polite">100%</span>
                            <button type="button" id="zIn" aria-label="Zoom in">+</button>
                            <button type="button" id="zReset">Reset</button>
                        </div>
                    </div>
                    <div id="diagramPane" class="body">
                        <div id="viewport" class="viewport"></div>
                        <aside id="details" class="details">
                            <h3>Node details</h3>
                            <p class="hint">Select a step, event or flow to see its details.</p>
                        </aside>
                    </div>
                    <pre id="xmlPane" hidden></pre>
                    <div id="meta" class="meta">No rearranged iFlow loaded yet.</div>
                </div>
            `;

            const root = this.shadowRoot;
            root.querySelectorAll("button[data-tab]").forEach(btn => {
                btn.addEventListener("click", () => {
                    this._tab = btn.dataset.tab;
                    root.querySelectorAll("button[data-tab]").forEach(b => b.classList.toggle("active", b === btn));
                    this._render();
                });
            });
            root.getElementById("zIn").addEventListener("click", () => this._setZoom(this._zoom * 1.2));
            root.getElementById("zOut").addEventListener("click", () => this._setZoom(this._zoom / 1.2));
            root.getElementById("zReset").addEventListener("click", () => this._setZoom(1));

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
            this._render();
        }

        _setZoom(value) {
            this._zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value));
            this._applyZoom();
        }

        _applyZoom() {
            const root = this.shadowRoot;
            root.getElementById("zLbl").textContent = `${Math.round(this._zoom * 100)}%`;
            const svg = root.getElementById("viewport").querySelector("svg");
            if (!svg) return;
            const vb = svg.viewBox && svg.viewBox.baseVal;
            if (vb && vb.width && vb.height) {
                svg.setAttribute("width", String(Math.round(vb.width * this._zoom)));
                svg.setAttribute("height", String(Math.round(vb.height * this._zoom)));
            }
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
            this._select(target ? target.getAttribute("data-bpmn-id") : null);
        }

        _select(bpmnId) {
            this._selectedId = bpmnId;
            const root = this.shadowRoot;
            root.querySelectorAll("#viewport g.selected").forEach(g => g.classList.remove("selected"));
            if (bpmnId) {
                root.querySelectorAll("#viewport g[data-bpmn-id]")
                    .forEach(g => {
                        if (g.getAttribute("data-bpmn-id") === bpmnId) g.classList.add("selected");
                    });
            }
            this._renderDetails();
        }

        _renderDetails() {
            const root = this.shadowRoot;
            const panel = root.getElementById("details");
            panel.replaceChildren();

            const heading = document.createElement("h3");
            heading.textContent = "Node details";
            panel.appendChild(heading);

            const item = this._findItem(this._selectedId);
            if (!item) {
                const hint = document.createElement("p");
                hint.className = "hint";
                hint.textContent = "Select a step, event or flow to see its details.";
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
            else this._renderDetails();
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
        }
    };
});
