const test = require("node:test");
const assert = require("node:assert/strict");
const { fromJson, compileToZip } = require("@cpi-ai/compiler");
const {
  importIflowArchive,
  reverseParseIflw,
  listPackageArtifacts,
  pullArtifactFromCpi
} = require("../srv/iflow-importer");

test("round-trip compiles -> imports -> preserves adapters, components, routers, scripts, parameters, and recompiles", async () => {
  const original = {
    name: "Order_Import_RoundTrip",
    sender: {
      type: "HTTPS",
      config: { name: "HTTPS", system: "Postman", address: "/orders/import" }
    },
    receiver: {
      type: "HTTP",
      config: {
        name: "HTTP_Receiver",
        system: "ERP",
        url: "https://erp.example.com/api/orders",
        method: "POST",
        authentication: "Basic",
        credentialName: "ERP_BASIC_CRED",
        timeout: 45000
      }
    },
    components: [
      {
        id: "cm_1",
        type: "ContentModifier",
        config: {
          name: "Set Correlation",
          headers: [{ name: "X-Order-Source", type: "constant", value: "Portal" }],
          bodyType: "constant",
          wrapContent: "{\"ok\":true}"
        }
      },
      {
        id: "gs_1",
        type: "GroovyScript",
        config: { name: "Enrich Payload", scriptName: "enrich.groovy" }
      },
      {
        id: "http_1",
        type: "HttpCall",
        config: {
          name: "Check Inventory",
          system: "WMS",
          url: "https://wms.example.com/stock",
          method: "GET",
          authentication: "None"
        }
      },
      {
        id: "rt_1",
        type: "Router",
        config: {
          name: "Route Order",
          routes: [{ condition: "${header.priority} = 'HIGH'", target: "gs_1" }],
          defaultRoute: { target: "http_1" }
        }
      }
    ],
    connections: [
      { from: "sender", to: "cm_1" },
      { from: "cm_1", to: "rt_1" },
      { from: "rt_1", to: "gs_1" },
      { from: "rt_1", to: "http_1" },
      { from: "gs_1", to: "receiver" },
      { from: "http_1", to: "receiver" }
    ],
    subProcesses: [
      {
        id: "sub_audit",
        name: "Audit Subprocess",
        components: [
          { id: "cm_sub", type: "ContentModifier", config: { name: "Log Audit" } }
        ]
      }
    ],
    resources: [
      {
        name: "enrich.groovy",
        type: "groovy",
        content: "def Message processData(Message message) { return message }"
      }
    ]
  };

  const compiled = await compileToZip(fromJson(original));
  const zipBuf = Buffer.isBuffer(compiled) ? compiled : Buffer.from(compiled);

  const imported = await importIflowArchive(zipBuf, {
    fileName: "Order_Import_RoundTrip.zip",
    autoArrange: true
  });

  assert.equal(imported.mode, "editable", `Expected editable import, got unsupported: ${imported.unsupported.join(", ")}`);
  assert.equal(imported.flowName, "Order_Import_RoundTrip");
  assert.equal(imported.compilerJson.sender.type, "HTTPS");
  assert.equal(imported.compilerJson.sender.config.address, "/orders/import");
  assert.equal(imported.compilerJson.receiver.type, "HTTP");
  assert.equal(imported.compilerJson.receiver.config.url, "https://erp.example.com/api/orders");
  assert.equal(imported.compilerJson.receiver.config.credentialName, "ERP_BASIC_CRED");
  assert.equal(imported.compilerJson.resources.length, 1);
  assert.equal(imported.compilerJson.resources[0].name, "enrich.groovy");
  assert.equal(imported.compilerJson.subProcesses.length, 1);
  assert.ok(imported.preview?.svg && imported.preview.svg.includes("<svg"));
  assert.ok(Object.keys(imported.nodeMap).length >= 5);

  const cm = imported.compilerJson.components.find((c) => c.id === "cm_1");
  assert.equal(cm?.type, "ContentModifier");
  assert.equal(cm?.config?.headers?.[0]?.name, "X-Order-Source");
  assert.equal(cm?.config?.wrapContent, "{\"ok\":true}");

  const httpCall = imported.compilerJson.components.find((c) => c.id === "http_1");
  assert.equal(httpCall?.type, "HttpCall");
  assert.equal(httpCall?.config?.url, "https://wms.example.com/stock");

  const rt = imported.compilerJson.components.find((c) => c.id === "rt_1");
  assert.equal(rt?.type, "Router");
  assert.equal(rt?.config?.routes?.[0]?.target, "gs_1");
  assert.equal(rt?.config?.defaultRoute?.target, "http_1");

  // Re-compile imported JSON to confirm valid CPI artifact
  const recompiled = await compileToZip(fromJson(imported.compilerJson));
  assert.ok(recompiled.length > 1000);
});

test("reverseParseIflw parses SAP ErrorEventSubProcessTemplate exception subprocesses", () => {
  const xmlWithEx = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn2:definitions xmlns:bpmn2="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:ifl="http:///com.sap.ifl.model/Ifl.xsd" id="Definitions_1">
  <bpmn2:collaboration id="Collaboration_1">
    <bpmn2:participant id="Participant_Process_1" ifl:type="IntegrationProcess" name="Integration Process" processRef="Process_1"/>
  </bpmn2:collaboration>
  <bpmn2:process id="Process_1" name="Integration Process">
    <bpmn2:startEvent id="StartEvent_2" name="Start"><bpmn2:messageEventDefinition/></bpmn2:startEvent>
    <bpmn2:endEvent id="EndEvent_2" name="End"><bpmn2:messageEventDefinition/></bpmn2:endEvent>
    <bpmn2:sequenceFlow id="SequenceFlow_1" sourceRef="StartEvent_2" targetRef="EndEvent_2"/>
    <bpmn2:subProcess id="SubProcess_Ex" name="Exception Subprocess" triggeredByEvent="true">
      <bpmn2:extensionElements>
        <ifl:property><key>activityType</key><value>ErrorEventSubProcessTemplate</value></ifl:property>
      </bpmn2:extensionElements>
      <bpmn2:startEvent id="StartEvent_Ex" name="Error Start"><bpmn2:errorEventDefinition/></bpmn2:startEvent>
      <bpmn2:callActivity id="cm_ex" name="Format Error">
        <bpmn2:extensionElements>
          <ifl:property><key>activityType</key><value>Enricher</value></ifl:property>
          <ifl:property><key>wrapContent</key><value>Error handled</value></ifl:property>
        </bpmn2:extensionElements>
      </bpmn2:callActivity>
      <bpmn2:endEvent id="EndEvent_Ex" name="End"/>
      <bpmn2:sequenceFlow id="SequenceFlow_Ex1" sourceRef="StartEvent_Ex" targetRef="cm_ex"/>
      <bpmn2:sequenceFlow id="SequenceFlow_Ex2" sourceRef="cm_ex" targetRef="EndEvent_Ex"/>
    </bpmn2:subProcess>
  </bpmn2:process>
</bpmn2:definitions>`;

  const parsed = reverseParseIflw(xmlWithEx, { flowName: "Ex_Flow" });
  assert.equal(parsed.unsupported.length, 0);
  assert.equal(parsed.compilerJson.exceptionSubprocesses.length, 1);
  assert.equal(parsed.compilerJson.exceptionSubprocesses[0].components[0].id, "cm_ex");
  assert.equal(parsed.compilerJson.exceptionSubprocesses[0].components[0].config.wrapContent, "Error handled");
});

test("unsupported non-compiler SAP elements safely fall back to readonly view/push mode", async () => {
  const unsupportedIflw = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn2:definitions xmlns:bpmn2="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" xmlns:ifl="http:///com.sap.ifl.model/Ifl.xsd" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" id="Definitions_1">
  <bpmn2:collaboration id="Collaboration_1">
    <bpmn2:participant id="Participant_Process_1" ifl:type="IntegrationProcess" name="Timer Flow" processRef="Process_1"/>
  </bpmn2:collaboration>
  <bpmn2:process id="Process_1" name="Integration Process">
    <bpmn2:startEvent id="StartEvent_Timer" name="Run Every Hour">
      <bpmn2:timerEventDefinition/>
    </bpmn2:startEvent>
    <bpmn2:endEvent id="EndEvent_2" name="End"/>
    <bpmn2:sequenceFlow id="SequenceFlow_1" sourceRef="StartEvent_Timer" targetRef="EndEvent_2"/>
  </bpmn2:process>
  <bpmndi:BPMNDiagram id="BPMNDiagram_1">
    <bpmndi:BPMNPlane id="BPMNPlane_1" bpmnElement="Collaboration_1">
      <bpmndi:BPMNShape id="BPMNShape_Participant_Process_1" bpmnElement="Participant_Process_1">
        <dc:Bounds x="200" y="100" width="400" height="160"/>
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="BPMNShape_StartEvent_Timer" bpmnElement="StartEvent_Timer">
        <dc:Bounds x="240" y="160" width="32" height="32"/>
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="BPMNShape_EndEvent_2" bpmnElement="EndEvent_2">
        <dc:Bounds x="520" y="160" width="32" height="32"/>
      </bpmndi:BPMNShape>
      <bpmndi:BPMNEdge id="BPMNEdge_SequenceFlow_1" bpmnElement="SequenceFlow_1">
        <di:waypoint x="272" y="176"/>
        <di:waypoint x="520" y="176"/>
      </bpmndi:BPMNEdge>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn2:definitions>`;

  const parsed = reverseParseIflw(unsupportedIflw, { flowName: "Timer_Flow" });
  assert.ok(parsed.unsupported.some((u) => /Timer Start Event/i.test(u)));

  const imported = await importIflowArchive(Buffer.from(unsupportedIflw, "utf8"), {
    fileName: "Timer_Flow.iflw",
    autoArrange: false
  });
  assert.equal(imported.mode, "readonly");
  assert.equal(imported.compilerJson, null);
  assert.ok(imported.unsupported.length >= 1);
  assert.ok(imported.preview?.svg && imported.preview.svg.includes("<svg"));
});

test("listPackageArtifacts and pullArtifactFromCpi use deployer._request cleanly", async () => {
  const sampleZip = await compileToZip(
    fromJson({
      name: "PulledFlow",
      sender: { type: "HTTPS", config: { address: "/pulled" } },
      components: [{ id: "c1", type: "ContentModifier", config: { name: "Step1" } }],
      connections: [{ from: "sender", to: "c1" }]
    })
  );

  const mockDeployer = {
    async _request(cfg) {
      if (cfg.url.includes("/IntegrationDesigntimeArtifacts?")) {
        return {};
      }
      if (cfg.url.endsWith("/$value")) {
        return { data: sampleZip };
      }
      return {
        data: {
          d: {
            results: [
              { Id: "Flow_B", Name: "Flow B", Version: "1.0.2", PackageId: "cpipackage" },
              { Id: "Flow_A", Name: "Flow A", Version: "Active", PackageId: "cpipackage" }
            ]
          }
        }
      };
    }
  };

  const artifacts = await listPackageArtifacts(mockDeployer, "cpipackage");
  assert.equal(artifacts.length, 2);
  assert.equal(artifacts[0].id, "Flow_A");
  assert.equal(artifacts[1].version, "1.0.2");

  const pulledBuf = await pullArtifactFromCpi(mockDeployer, { artifactId: "PulledFlow", version: "active" });
  assert.ok(Buffer.isBuffer(pulledBuf));
  const imported = await importIflowArchive(pulledBuf, { fileName: "PulledFlow.zip", autoArrange: false });
  assert.equal(imported.mode, "editable");
  assert.equal(imported.flowName, "PulledFlow");
});
