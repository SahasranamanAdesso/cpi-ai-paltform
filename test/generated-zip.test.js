const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const root = path.join(__dirname, "..");
const { readGeneratedZip } = require(path.join(root, "srv", "generated-zip.js"));
const { fromJson, compileToZip } = require("@cpi-ai/compiler");

// A flow with a sender, a router and an HTTP receiver (the receiver must sit above the process)
function routerFlowJson() {
  return {
    name: "GeneratedZipFlow",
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

test("without includeSvg the compiler ZIP is returned as the same bytes, with no preview", async () => {
  const input = await compiledZip();
  const before = Buffer.from(input);

  const result = readGeneratedZip(input, "GeneratedZipFlow.zip");

  assert.equal(result.zipBuffer, input);
  assert.ok(result.zipBuffer.equals(before));
  assert.equal(result.preview, null);
  assert.equal(result.previewSvg, null);
  assert.deepEqual(result.warnings, []);
});

test("with includeSvg the preview is read from the ZIP and the ZIP is not modified", async () => {
  const input = await compiledZip();
  const before = Buffer.from(input);

  const result = readGeneratedZip(input, "GeneratedZipFlow.zip", { includeSvg: true });

  assert.ok(result.zipBuffer.equals(before), "the platform changed the compiler ZIP");
  assert.match(result.previewSvg, /^<svg[\s>]/);
  assert.equal(result.preview.name, "GeneratedZipFlow");
  assert.equal(result.preview.svg, result.previewSvg);
  assert.match(result.preview.xml, /<bpmn2:definitions[\s>]/);
  assert.ok(result.preview.snapshot.shapes.length > 0);
});

test("a ZIP the preview cannot read is kept unchanged and reported as a warning", () => {
  const broken = Buffer.from("this is not a zip archive");

  const result = readGeneratedZip(broken, "Broken.zip", { includeSvg: true });

  assert.equal(result.zipBuffer, broken);
  assert.equal(result.previewSvg, null);
  assert.equal(result.preview, null);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /preview could not be shown/);
});
