/**
 * Helpers for Phase 1 interactive iFlow editing & AI refinement:
 *   - `getEditorSchema(capabilities)`: exposes compiler schemas for UI forms
 *   - `buildNodeMap(flow, completedJson, previewXml)`: maps BPMN diagram IDs
 *     back to editable entries in compilerJson
 *   - `buildRefinePrompt(prompt, currentJson)`: builds an AI prompt that
 *     refines an existing (possibly hand-edited) flow instead of restarting
 */

const { DOMParser } = require("@xmldom/xmldom");
const { redactSecurityMaterial } = require("./security-material");

function parseMessageFlows(previewXml) {
  if (typeof previewXml !== "string" || !previewXml.trim()) {
    return [];
  }

  try {
    const doc = new DOMParser().parseFromString(previewXml, "text/xml");
    const list = doc.getElementsByTagNameNS("*", "messageFlow");
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      const id = el.getAttribute("id") || "";
      const sourceRef = el.getAttribute("sourceRef") || "";
      const targetRef = el.getAttribute("targetRef") || "";
      if (id) {
        out.push({ id, sourceRef, targetRef });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Maps every clickable BPMN id in the generated diagram back to the
 * corresponding section of `completedJson`.
 *
 * @param {object} flow           IFlow instance from fromJson(completedJson)
 * @param {object} completedJson  Compiler JSON used to build `flow`
 * @param {string} [previewXml]   Compiled .iflw XML (for messageFlow/participant links)
 * @returns {Record<string, object>}
 */
function buildNodeMap(flow, completedJson, previewXml = "") {
  const map = {};
  if (!completedJson || typeof completedJson !== "object") {
    return map;
  }

  map.Participant_Process_1 = { target: "flow", label: "Integration Flow" };
  map.StartEvent_2 = { target: "flow", label: "Start Event" };
  map.EndEvent_2 = { target: "flow", label: "End Event" };
  map.Participant_1 = { target: "sender", label: "Sender Adapter" };
  map.Participant_2 = { target: "receiver", label: "Receiver Adapter" };

  const componentByTechnicalId = new Map();

  const registerComponents = (defs, buildEntry) => {
    if (!Array.isArray(defs)) {
      return;
    }
    defs.forEach((def, index) => {
      const resolved = def?.id ? flow?.resolveCanonicalId?.(def.id) : null;
      const technicalId = resolved?.id || def?.id;
      if (!technicalId) {
        return;
      }
      const entry = buildEntry(def, index, technicalId);
      map[technicalId] = entry;
      componentByTechnicalId.set(technicalId, entry);
    });
  };

  registerComponents(completedJson.components, (def, index, technicalId) => ({
    target: "component",
    index,
    id: def.id || technicalId,
    bpmnId: technicalId,
    type: def.type
  }));

  const subProcesses = Array.isArray(completedJson.subProcesses)
    ? completedJson.subProcesses
    : [];
  const compiledSubProcesses = flow?.getSubProcesses?.() || [];

  subProcesses.forEach((subDef, subIndex) => {
    const compiledSub = compiledSubProcesses[subIndex];
    if (compiledSub?.id) {
      map[compiledSub.id] = {
        target: "subProcess",
        subIndex,
        id: subDef.id || compiledSub.id
      };
    }
    registerComponents(subDef?.components, (def, index, technicalId) => ({
      target: "subComponent",
      subIndex,
      index,
      id: def.id || technicalId,
      bpmnId: technicalId,
      type: def.type
    }));
  });

  const exSubProcesses = Array.isArray(completedJson.exceptionSubprocesses)
    ? completedJson.exceptionSubprocesses
    : [];
  const compiledExSubProcesses = flow?.getExceptionSubprocesses?.() || [];

  exSubProcesses.forEach((exDef, exIndex) => {
    const compiledEx = compiledExSubProcesses[exIndex];
    if (compiledEx?.id) {
      map[compiledEx.id] = {
        target: "exceptionSubprocess",
        exIndex,
        id: exDef.id || compiledEx.id
      };
    }
    registerComponents(exDef?.components, (def, index, technicalId) => ({
      target: "exComponent",
      exIndex,
      index,
      id: def.id || technicalId,
      bpmnId: technicalId,
      type: def.type
    }));
  });

  // Map messageFlows and mid-flow receiver participants back to sender/receiver/call
  for (const mf of parseMessageFlows(previewXml)) {
    if (mf.sourceRef === "Participant_1") {
      map[mf.id] = { target: "sender", label: "Sender Channel" };
    } else if (mf.targetRef === "Participant_2") {
      map[mf.id] = { target: "receiver", label: "Receiver Channel" };
    } else if (componentByTechnicalId.has(mf.sourceRef)) {
      const owner = componentByTechnicalId.get(mf.sourceRef);
      map[mf.id] = owner;
      if (mf.targetRef && !map[mf.targetRef]) {
        map[mf.targetRef] = owner;
      }
    }
  }

  return map;
}

/**
 * Extracts a compact, UI-friendly schema dictionary from compiler capabilities.
 */
function getEditorSchema(capabilities) {
  const components = {};
  for (const c of capabilities?.components || []) {
    components[c.type] = {
      type: c.type,
      displayName: c.displayName || c.type,
      requiredProperties: c.requiredProperties || [],
      optionalProperties: c.optionalProperties || {},
      example: c.example || {},
      notes: c.notes || ""
    };
  }

  const adapters = {};
  for (const a of capabilities?.adapters || []) {
    if (!adapters[a.type]) {
      adapters[a.type] = {};
    }
    adapters[a.type][a.direction] = {
      type: a.type,
      direction: a.direction,
      displayName: a.displayName || `${a.type} ${a.direction}`,
      requiredProperties: a.requiredProperties || [],
      optionalProperties: a.optionalProperties || {},
      example: a.example || {},
      notes: a.notes || ""
    };
  }

  return {
    components,
    adapters,
    resourceTypes: capabilities?.resources || ["groovy", "mapping", "xsd", "xslt"]
  };
}

/**
 * Builds an instruction prompt for updating an existing compiler JSON flow
 * while preserving untouched manual edits.
 */
function buildRefinePrompt(prompt, currentJson) {
  const safeJson = redactSecurityMaterial(currentJson);

  return `
Update the existing SAP Integration Suite compiler JSON below according to
the user's change request.

CURRENT COMPILER JSON (includes the user's current diagram and manual edits):
${JSON.stringify(safeJson, null, 2)}

USER CHANGE REQUEST:
${prompt}

REFINEMENT RULES:
1. Modify ONLY what the user asked to change or add.
2. Preserve all existing component IDs, names, configurations, URLs,
   credentialName values, resources, subProcesses, and exceptionSubprocesses
   that are unrelated to the change request.
3. Keep the top-level "name" unchanged unless the user explicitly asks to
   rename the flow.
4. Keep all connections and Router routes consistent after any additions or
   removals.
5. Do not invent unsupported component types, adapter types, or properties.
6. Return the COMPLETE updated compiler JSON only (no Markdown, no code fences).
`;
}

/**
 * Builds an instruction prompt for modifying an imported SAP CPI .iflw BPMN
 * XML flow when no prior compiler JSON exists (for example, non-compiler
 * SAP elements), preserving its flow name, adapters, endpoints, and logic.
 */
function buildRefineXmlPrompt(prompt, currentIflwXml, flowName = "") {
  const withoutDiagram = String(currentIflwXml || "")
    .replace(/<bpmndi:BPMNDiagram[\s\S]*?<\/bpmndi:BPMNDiagram>/gi, "")
    .trim();
  const maxXmlChars = 60000;
  const trimmedXml =
    withoutDiagram.length > maxXmlChars
      ? `${withoutDiagram.slice(0, maxXmlChars)}\n<!-- truncated -->`
      : withoutDiagram;

  return `
Update the existing SAP Cloud Integration (CPI) iFlow BPMN XML shown below
according to the user's change request, and output the complete resulting
compiler JSON.

CURRENT FLOW NAME: ${flowName || "ImportedFlow"}

CURRENT SAP CPI .iflw BPMN XML (currently loaded on screen):
${trimmedXml}

USER CHANGE REQUEST:
${prompt}

REFINEMENT RULES:
1. Apply the change request directly onto the integration flow above — do NOT
   invent an unrelated new scenario.
2. Preserve the existing flow name ("${flowName || "from XML"}") unless the
   user explicitly asks to rename it.
3. Preserve all existing sender/receiver adapters, URL paths, target URLs,
   credentialName values, HTTP methods, headers/properties, Groovy/XSLT/mapping
   steps, routers, connections, and externalized parameters from the XML that
   are unrelated to the change request.
4. If the XML contains any SAP CPI step outside the compiler's supported
   component list, represent or preserve its intent cleanly using the closest
   supported component (e.g., ContentModifier, GroovyScript, or XsltMapping).
5. Do not invent unsupported component types, adapter types, or properties.
6. Return the COMPLETE updated compiler JSON only (no Markdown, no code fences).
`;
}

module.exports = {
  buildNodeMap,
  getEditorSchema,
  buildRefinePrompt,
  buildRefineXmlPrompt
};
