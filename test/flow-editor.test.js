const test = require("node:test");
const assert = require("node:assert/strict");
const { fromJson, compileToZip, getCapabilities } = require("@cpi-ai/compiler");
const { buildNodeMap, getEditorSchema, buildRefinePrompt, buildRefineXmlPrompt } = require("../srv/flow-editor");
const { readGeneratedZip } = require("../srv/generated-zip");

function makeSampleFlowJson() {
  return {
    name: "Order_Sync_Flow",
    description: "Test interactive editing flow",
    sender: {
      type: "HTTPS",
      config: { name: "HTTPS", system: "Postman", address: "/orders/v1" }
    },
    receiver: {
      type: "HTTP",
      config: { system: "ERP", url: "https://api.example.com/orders", method: "POST", authentication: "None" }
    },
    components: [
      {
        id: "cm_1",
        type: "ContentModifier",
        config: {
          name: "Set Correlation Header",
          headers: [{ name: "X-Correlation-Id", type: "header", value: "SAP_MessageProcessingLogID" }],
          properties: []
        }
      },
      {
        id: "http_lookup_1",
        type: "HttpCall",
        config: {
          name: "Lookup Customer",
          system: "CRM",
          url: "https://customers.example.com/lookup",
          method: "GET",
          authentication: "None"
        }
      }
    ],
    connections: [
      { from: "sender", to: "cm_1" },
      { from: "cm_1", to: "http_lookup_1" },
      { from: "http_lookup_1", to: "receiver" }
    ],
    subProcesses: [
      {
        id: "sub_enrich",
        name: "Enrich Order",
        components: [
          {
            id: "script_sub_1",
            type: "GroovyScript",
            config: { name: "Format Payload", scriptName: "format.groovy" }
          }
        ]
      }
    ],
    exceptionSubprocesses: [
      {
        id: "ex_default",
        name: "Exception Handler",
        components: [
          {
            id: "cm_err_1",
            type: "ContentModifier",
            config: {
              name: "Build Error Reply",
              bodyType: "constant",
              wrapContent: "{\"error\":\"failed\"}"
            }
          }
        ]
      }
    ],
    resources: [
      {
        name: "format.groovy",
        type: "groovy",
        content: "def Message processData(Message message) { return message }"
      }
    ],
    securityMaterial: [
      {
        name: "ORDER_API_CRED",
        kind: "UserCredential",
        user: "api_user",
        password: "SuperSecretPassword123!"
      }
    ]
  };
}

test("getEditorSchema exposes components, grouped adapters, and resourceTypes", () => {
  const caps = getCapabilities();
  const schema = getEditorSchema(caps);

  assert.ok(schema.components.ContentModifier, "ContentModifier schema missing");
  assert.ok(schema.components.Router, "Router schema missing");
  assert.ok(schema.adapters.HTTPS?.Sender, "HTTPS Sender adapter schema missing");
  assert.ok(schema.adapters.HTTP?.Receiver, "HTTP Receiver adapter schema missing");
  assert.ok(Array.isArray(schema.resourceTypes) && schema.resourceTypes.includes("groovy"));
});

test("buildRefinePrompt redacts passwords and preserves existing JSON context", () => {
  const flowJson = makeSampleFlowJson();
  const prompt = buildRefinePrompt("Add a groovy script after Lookup Customer", flowJson);

  assert.ok(prompt.includes("Order_Sync_Flow"));
  assert.ok(prompt.includes("Add a groovy script after Lookup Customer"));
  assert.ok(prompt.includes("ORDER_API_CRED"));
  assert.equal(prompt.includes("SuperSecretPassword123!"), false, "secret password leaked into AI prompt");
});

test("buildNodeMap maps flow roots, adapters, components, mid-flow calls, subProcesses, and exceptionSubprocesses", async () => {
  const flowJson = makeSampleFlowJson();
  const flow = fromJson(flowJson);
  const rawZip = await compileToZip(flow);
  const zipBuffer = Buffer.isBuffer(rawZip) ? rawZip : Buffer.from(rawZip);
  const view = readGeneratedZip(zipBuffer, "Order_Sync_Flow.zip", { includeSvg: true });

  const nodeMap = buildNodeMap(flow, flowJson, view.preview?.xml || "");

  assert.equal(nodeMap.Participant_Process_1?.target, "flow");
  assert.equal(nodeMap.StartEvent_2?.target, "flow");
  assert.equal(nodeMap.EndEvent_2?.target, "flow");
  assert.equal(nodeMap.Participant_1?.target, "sender");
  assert.equal(nodeMap.Participant_2?.target, "receiver");

  const entries = Object.values(nodeMap);
  const cmEntry = entries.find((e) => e.id === "cm_1");
  const httpEntry = entries.find((e) => e.id === "http_lookup_1");
  const subEntry = entries.find((e) => e.target === "subProcess");
  const subStepEntry = entries.find((e) => e.id === "script_sub_1");
  const exEntry = entries.find((e) => e.target === "exceptionSubprocess");
  const exStepEntry = entries.find((e) => e.id === "cm_err_1");

  assert.equal(cmEntry?.target, "component");
  assert.equal(httpEntry?.target, "component");
  assert.ok(subEntry, "subProcess should be mapped");
  assert.equal(subStepEntry?.target, "subComponent");
  assert.ok(exEntry, "exceptionSubprocess should be mapped");
  assert.equal(exStepEntry?.target, "exComponent");

  // Mid-flow HttpCall messageFlow / external participant maps back to http_lookup_1
  const httpMappedKeys = Object.entries(nodeMap)
    .filter(([, val]) => val.id === "http_lookup_1")
    .map(([key]) => key);
  assert.ok(httpMappedKeys.length >= 2, "mid-flow HttpCall should map its task plus participant/messageFlow");
});

test("manual edit and step insertion recompile into a valid updated ZIP and nodeMap", async () => {
  const edited = makeSampleFlowJson();
  edited.receiver.config.url = "https://updated.example.com/v2/orders";
  edited.components.push({
    id: "GroovyScript_2",
    type: "GroovyScript",
    config: { name: "Log Order Payload", scriptName: "log_order.groovy" }
  });
  edited.connections = [
    { from: "sender", to: "cm_1" },
    { from: "cm_1", to: "http_lookup_1" },
    { from: "http_lookup_1", to: "GroovyScript_2" },
    { from: "GroovyScript_2", to: "receiver" }
  ];
  edited.resources.push({
    name: "log_order.groovy",
    type: "groovy",
    content: "def Message processData(Message message) { return message }"
  });

  const flow = fromJson(edited);
  const rawZip = await compileToZip(flow);
  const zipBuffer = Buffer.isBuffer(rawZip) ? rawZip : Buffer.from(rawZip);
  const view = readGeneratedZip(zipBuffer, "Order_Sync_Flow.zip", { includeSvg: true });
  const nodeMap = buildNodeMap(flow, edited, view.preview?.xml || "");

  assert.ok(view.preview?.svg && view.preview.svg.includes("<svg"), "recompiled diagram SVG should be valid");
  assert.ok(view.preview?.xml && view.preview.xml.includes("https://updated.example.com/v2/orders"), "edited receiver URL should appear in .iflw XML");
  const addedEntry = Object.values(nodeMap).find((e) => e.id === "GroovyScript_2");
  assert.equal(addedEntry?.target, "component");
  assert.equal(addedEntry?.type, "GroovyScript");
});

test("buildRefineXmlPrompt strips diagram layout noise and anchors refinement on the loaded .iflw XML", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn2:definitions id="Definitions_1">
  <bpmn2:process id="Process_1"><bpmn2:callActivity id="XmlMod_1" name="Remove Header"/></bpmn2:process>
  <bpmndi:BPMNDiagram id="BPMNDiagram_1"><bpmndi:BPMNPlane id="BPMNPlane_1"/></bpmndi:BPMNDiagram>
</bpmn2:definitions>`;

  const refined = buildRefineXmlPrompt("Add a Groovy logging step after Remove Header", xml, "Common_Flow_IDOC");
  assert.ok(refined.includes("CURRENT FLOW NAME: Common_Flow_IDOC"));
  assert.ok(refined.includes("XmlMod_1"));
  assert.ok(refined.includes("Add a Groovy logging step after Remove Header"));
  assert.ok(!refined.includes("BPMNDiagram_1"), "diagram layout block should be stripped from prompt");
});
