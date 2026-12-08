const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const AdmZip = require("adm-zip");

const root = path.join(__dirname, "..");
const viewer = require(path.join(root, "srv", "lib", "iflow-viewer"));
const { fromJson, compileToZip, compileToZipWithReport } = require("@cpi-ai/compiler");

// Same kind of flow as the compiler's own arrangement regression: a receiver outside the process
function routerFlowJson() {
  return {
    name: "ViewerTestFlow",
    sender: { type: "HTTPS", config: { name: "HTTPS", system: "Postman", address: "/route" } },
    receiver: { type: "HTTP", config: { system: "S4", url: "https://example.com/orders", authentication: "None" } },
    components: [
      { id: "prepare", type: "ContentModifier", config: { name: "Prepare", body: "hi", bodyType: "expression" } },
      {
        id: "route",
        type: "Router",
        config: {
          name: "Route by Type",
          routes: [{ condition: "${header.type} == 'A'", target: "handlerA" }],
          defaultRoute: { target: "handlerB" }
        }
      },
      { id: "handlerA", type: "ContentModifier", config: { name: "Handler A" } },
      { id: "handlerB", type: "ContentModifier", config: { name: "Handler B" } }
    ],
    connections: [
      { from: "sender", to: "prepare" },
      { from: "prepare", to: "route" },
      { from: "route", to: "handlerA" },
      { from: "route", to: "handlerB" },
      { from: "handlerA", to: "receiver" },
      { from: "handlerB", to: "receiver" }
    ]
  };
}

async function compiledZip() {
  const zip = await compileToZip(fromJson(routerFlowJson()));
  return Buffer.isBuffer(zip) ? zip : Buffer.from(zip);
}

function iflwXml(zipBuffer) {
  const entry = new AdmZip(zipBuffer).getEntries().find(e => e.entryName.endsWith(".iflw"));
  return entry.getData().toString("utf8");
}

test("compiled ZIPs from @cpi-ai/compiler arrive already rearranged", async () => {
  const { zip, layout } = await compileToZipWithReport(fromJson(routerFlowJson()));

  // The compiler reports every .iflw as arranged or unchanged, never skipped
  assert.ok(layout && layout.iflows.length > 0, "compiler returned no layout report");
  assert.deepEqual(layout.iflows.filter(i => i.status === "skipped"), []);
});

test("receivers sit above the Integration Process in the compiled diagram", async () => {
  const result = viewer.inspectZip(await compiledZip(), { fileName: "ViewerTestFlow.zip" });
  const shapes = result.iflows[0].snapshot.shapes;

  const pool = shapes.find(s => s.kind === "pool");
  const receivers = shapes.filter(s => s.kind === "participant" && s.badge === "Receiver");

  assert.ok(pool, "no Integration Process found");
  assert.ok(receivers.length > 0, "no receiver found");
  for (const r of receivers) {
    assert.ok(r.y + r.height <= pool.y - 49.5, `receiver ${r.name} is not above the process`);
  }
  assert.ok(
    receivers.some(r => Math.abs(pool.y - (r.y + r.height) - 50) < 0.5),
    "the top receiver is not exactly receiverGap (50) above the process"
  );
});

test("inspectZip renders an SVG with one element per shape and edge, and leaves the ZIP unchanged", async () => {
  const input = await compiledZip();
  const before = Buffer.from(input);

  const result = viewer.inspectZip(input);
  const item = result.iflows[0];

  assert.ok(input.equals(before), "inspectZip modified the ZIP");
  assert.equal(result.iflowCount, 1);
  assert.match(item.svg, /^<svg[\s>]/);

  const rendered = (item.svg.match(/data-bpmn-id="/g) || []).length;
  assert.equal(rendered, item.snapshot.shapes.length + item.snapshot.edges.length);
  assert.equal(item.xml, iflwXml(input));
});

test("inspectFlowFile accepts a .zip and a bare .iflw", async () => {
  const zip = await compiledZip();

  const fromZip = viewer.inspectFlowFile(zip, { fileName: "flow.zip" });
  assert.equal(fromZip.kind, "zip");

  const fromIflw = viewer.inspectFlowFile(Buffer.from(iflwXml(zip), "utf8"), { fileName: "flow.iflw" });
  assert.equal(fromIflw.kind, "iflw");
  assert.equal(fromIflw.iflows[0].name, "flow");
  assert.ok(fromIflw.iflows[0].snapshot.shapes.length > 0);
});

test("invalid input is rejected with a clear message", () => {
  assert.throws(() => viewer.inspectIflw("<not-bpmn/>"), /Not a valid BPMN2/);
  assert.throws(() => viewer.inspectIflw("   "), /Missing .iflw XML/);
  assert.throws(() => viewer.inspectZip(Buffer.from("plain text")), /Could not read ZIP archive/);
  assert.throws(() => viewer.inspectZip(Buffer.alloc(0)), /empty or not a valid ZIP/);
});

test("the platform viewer is read-only: no arranger code or exports remain", () => {
  assert.deepEqual(Object.keys(viewer).sort(), ["inspectFlowFile", "inspectIflw", "inspectZip"]);

  const engineDir = path.join(root, "srv", "lib", "iflow-viewer", "engine");
  assert.deepEqual(fs.readdirSync(engineDir).sort(), ["bpmn-adapter.js", "svg-renderer.js", "text-metrics.js"]);

  const arrangerNames = /arrangeIflwXml|applyArrangedToDom|arrangeZip|arrangeIflowZip|iflow-arranger|zip-arranger|iflow-arranger-engine|processIflowZip|\bplan\(/;
  const sources = [
    path.join(root, "srv", "lib", "iflow-viewer", "index.js"),
    path.join(engineDir, "bpmn-adapter.js"),
    path.join(engineDir, "svg-renderer.js"),
    path.join(engineDir, "text-metrics.js"),
    path.join(root, "srv", "generated-zip.js")
  ];
  for (const file of sources) {
    assert.ok(!arrangerNames.test(fs.readFileSync(file, "utf8")), `${path.basename(file)} still contains arranger code`);
  }
});

test("no code, config or documentation still references the external viewer package", () => {
  const forbidden = "@david10ten/cpi-ai-viewer";
  const files = [
    "package.json",
    "package-lock.json",
    "readme.md",
    "test-compiler.js",
    path.join("srv", "generated-zip.js"),
    path.join("srv", "cpiplatform-service.js"),
    path.join("srv", "cpiplatform-service.cds"),
    path.join("srv", "lib", "iflow-viewer", "index.js"),
    path.join("app", "iflowstudio", "webapp", "controller", "Main.controller.js"),
    path.join("app", "iflowstudio", "webapp", "view", "Main.view.xml"),
    path.join("app", "iflowstudio", "webapp", "lib", "iflow-viewer.js")
  ];

  for (const file of files) {
    const full = path.join(root, file);
    if (!fs.existsSync(full)) continue;
    assert.ok(!fs.readFileSync(full, "utf8").includes(forbidden), `${file} still references ${forbidden}`);
  }
});
