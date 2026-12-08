'use strict';

const { DOMParser } = require('@xmldom/xmldom');
const { wordWrapText } = require('./text-metrics');

const ACTIVITY_TAGS = new Set([
  'callActivity',
  'serviceTask',
  'scriptTask',
  'task',
  'sendTask',
  'receiveTask',
  'userTask',
  'manualTask',
  'businessRuleTask'
]);

const GATEWAY_TAGS = new Set([
  'exclusiveGateway',
  'parallelGateway',
  'inclusiveGateway',
  'eventBasedGateway',
  'complexGateway'
]);

const EVENT_TAGS = new Set([
  'startEvent',
  'endEvent',
  'intermediateCatchEvent',
  'intermediateThrowEvent',
  'boundaryEvent'
]);

function childElements(el, localName) {
  const out = [];
  if (!el || !el.childNodes) return out;
  for (let i = 0; i < el.childNodes.length; i++) {
    const n = el.childNodes[i];
    if (n.nodeType === 1 && (!localName || n.localName === localName)) out.push(n);
  }
  return out;
}

function firstChild(el, localName) {
  if (!el || !el.childNodes) return null;
  for (let i = 0; i < el.childNodes.length; i++) {
    const n = el.childNodes[i];
    if (n.nodeType === 1 && n.localName === localName) return n;
  }
  return null;
}

function getAttrLocal(el, name) {
  if (!el) return '';
  if (el.hasAttribute(name)) return el.getAttribute(name);
  if (el.attributes) {
    for (let i = 0; i < el.attributes.length; i++) {
      const a = el.attributes[i];
      if (a.localName === name || a.name === name) return a.value;
    }
  }
  return '';
}

function readIflProperties(el) {
  const props = {};
  const ext = firstChild(el, 'extensionElements');
  if (!ext) return props;
  for (const prop of childElements(ext, 'property')) {
    const keyEl = firstChild(prop, 'key');
    const valEl = firstChild(prop, 'value');
    const key = keyEl ? String(keyEl.textContent || '').trim() : '';
    const val = valEl ? String(valEl.textContent || '').trim() : '';
    if (key) props[key] = val;
  }
  return props;
}

function formatCoord(n) {
  const rounded = Math.round(Number(n) * 100) / 100;
  return Number.isInteger(rounded) ? `${rounded}.0` : String(rounded);
}

function parsePoints(str) {
  return String(str || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(p => p.split(',').map(Number));
}

function inferStepBadge(meta, obj) {
  if (!meta) return obj?.customData?.flavor || '';
  const p = meta.props || {};
  return p.subActivityType || p.activityType || p.ComponentType || meta.tag || '';
}

function parseIflwToModel(xmlText) {
  const parser = new DOMParser({
    onError: (level, msg) => {
      if (level === 'error' || level === 'fatalError') {
        throw new Error('Invalid XML in .iflw: ' + msg);
      }
    }
  });
  const doc = parser.parseFromString(xmlText, 'text/xml');
  const root = doc.documentElement;
  if (!root || root.localName !== 'definitions') {
    throw new Error('Not a valid BPMN2 .iflw file (missing <bpmn2:definitions>).');
  }

  const contents = {};
  const participants = new Map();
  const processes = new Map();
  const elementMeta = new Map();
  const flowMeta = new Map();
  const sequenceFlows = [];
  const messageFlows = [];

  for (const collab of childElements(root, 'collaboration')) {
    for (const part of childElements(collab, 'participant')) {
      const id = part.getAttribute('id');
      if (!id) continue;
      const name = part.getAttribute('name') || id;
      const processRef = part.getAttribute('processRef') || '';
      const iflType = getAttrLocal(part, 'type');
      participants.set(id, { id, name, processRef, iflType });
    }
    for (const mf of childElements(collab, 'messageFlow')) {
      const id = mf.getAttribute('id');
      if (!id) continue;
      const props = readIflProperties(mf);
      flowMeta.set(id, { id, tag: 'messageFlow', props });
      messageFlows.push({
        id,
        name: mf.getAttribute('name') || '',
        sourceRef: mf.getAttribute('sourceRef') || '',
        targetRef: mf.getAttribute('targetRef') || ''
      });
    }
  }

  for (const proc of childElements(root, 'process')) {
    const procId = proc.getAttribute('id');
    if (!procId) continue;
    const procInfo = {
      id: procId,
      name: proc.getAttribute('name') || procId,
      nodeIds: [],
      subProcesses: []
    };
    processes.set(procId, procInfo);

    const registerFlowNode = (el, subId = null) => {
      const id = el.getAttribute('id');
      if (!id) return;
      const props = readIflProperties(el);
      const name = el.getAttribute('name') || '';
      elementMeta.set(id, {
        id,
        tag: el.localName,
        name,
        props,
        processId: procId,
        subProcessId: subId
      });
      if (subId) {
        const sub = procInfo.subProcesses.find(s => s.id === subId);
        if (sub) sub.nodeIds.push(id);
      } else {
        procInfo.nodeIds.push(id);
      }
    };

    for (const child of childElements(proc)) {
      const tag = child.localName;
      if (ACTIVITY_TAGS.has(tag) || GATEWAY_TAGS.has(tag) || EVENT_TAGS.has(tag)) {
        registerFlowNode(child, null);
      } else if (tag === 'subProcess' || tag === 'transaction' || tag === 'adHocSubProcess') {
        const subId = child.getAttribute('id');
        if (!subId) continue;
        const subProps = readIflProperties(child);
        const subInfo = {
          id: subId,
          name: child.getAttribute('name') || 'Exception Subprocess',
          props: subProps,
          triggeredByEvent: child.getAttribute('triggeredByEvent') === 'true',
          nodeIds: []
        };
        procInfo.subProcesses.push(subInfo);
        procInfo.nodeIds.push(subId);
        elementMeta.set(subId, {
          id: subId,
          tag,
          name: subInfo.name,
          props: subProps,
          processId: procId,
          subProcessId: null,
          isSubProcess: true
        });
        for (const subChild of childElements(child)) {
          const stag = subChild.localName;
          if (ACTIVITY_TAGS.has(stag) || GATEWAY_TAGS.has(stag) || EVENT_TAGS.has(stag)) {
            registerFlowNode(subChild, subId);
          } else if (stag === 'sequenceFlow') {
            sequenceFlows.push({
              id: subChild.getAttribute('id'),
              name: subChild.getAttribute('name') || '',
              sourceRef: subChild.getAttribute('sourceRef') || '',
              targetRef: subChild.getAttribute('targetRef') || ''
            });
          }
        }
      } else if (tag === 'sequenceFlow') {
        sequenceFlows.push({
          id: child.getAttribute('id'),
          name: child.getAttribute('name') || '',
          sourceRef: child.getAttribute('sourceRef') || '',
          targetRef: child.getAttribute('targetRef') || ''
        });
      }
    }
  }

  const diagram = firstChild(root, 'BPMNDiagram');
  const plane = firstChild(diagram, 'BPMNPlane');
  if (!plane) {
    throw new Error('Missing <bpmndi:BPMNPlane> in .iflw diagram.');
  }

  const shapeByBpmn = new Map();
  const shapeDomById = new Map();
  const edgeDomById = new Map();
  const originalShapeBounds = new Map();
  const originalEdgeWaypoints = new Map();

  for (const shapeEl of childElements(plane, 'BPMNShape')) {
    const id = shapeEl.getAttribute('id');
    const bpmnEl = shapeEl.getAttribute('bpmnElement');
    if (!id || !bpmnEl) continue;
    const boundsEl = firstChild(shapeEl, 'Bounds');
    const x = boundsEl ? Number(boundsEl.getAttribute('x') || 0) : 0;
    const y = boundsEl ? Number(boundsEl.getAttribute('y') || 0) : 0;
    const width = boundsEl ? Number(boundsEl.getAttribute('width') || 100) : 100;
    const height = boundsEl ? Number(boundsEl.getAttribute('height') || 60) : 60;
    shapeByBpmn.set(bpmnEl, id);
    shapeDomById.set(id, shapeEl);
    originalShapeBounds.set(id, { x, y, width, height });
  }

  for (const edgeEl of childElements(plane, 'BPMNEdge')) {
    const id = edgeEl.getAttribute('id');
    const bpmnEl = edgeEl.getAttribute('bpmnElement');
    if (!id || !bpmnEl) continue;
    edgeDomById.set(id, edgeEl);
    const wps = childElements(edgeEl, 'waypoint').map(wp => [
      Number(wp.getAttribute('x') || 0),
      Number(wp.getAttribute('y') || 0)
    ]);
    originalEdgeWaypoints.set(id, wps);
  }

  let poolIndex = 0;
  for (const [partId, part] of participants) {
    const shapeId = shapeByBpmn.get(partId);
    if (!shapeId) continue;
    const bounds = originalShapeBounds.get(shapeId);
    const isPool = Boolean(part.processRef && processes.has(part.processRef)) ||
      part.iflType === 'IntegrationProcess' ||
      part.iflType === 'LocalIntegrationProcess';

    const objId = partId;
    if (isPool) {
      const flavor = part.iflType === 'LocalIntegrationProcess'
        ? 'LocalIntegrationProcess'
        : part.iflType === 'IntegrationProcess'
          ? 'Process'
          : (poolIndex === 0 ? 'Process' : 'LocalIntegrationProcess');
      poolIndex++;
      contents[objId] = {
        id: objId,
        name: part.name,
        process: part.processRef,
        customData: { type: 'Pool', flavor }
      };
      const proc = processes.get(part.processRef);
      const symbols = {};
      if (proc) {
        for (const nid of proc.nodeIds) {
          const meta = elementMeta.get(nid);
          if (meta && !meta.subProcessId) {
            const childShapeId = shapeByBpmn.get(nid);
            if (childShapeId) symbols[childShapeId] = true;
          }
        }
      }
      contents[shapeId] = {
        id: shapeId,
        isShape: true,
        object: objId,
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        symbols,
        classDefinition: 'sap.bpm.modelling.ui.PoolSymbol'
      };
    } else {
      contents[objId] = {
        id: objId,
        name: part.name,
        customData: { type: 'Participant', flavor: part.iflType || 'Participant' }
      };
      contents[shapeId] = {
        id: shapeId,
        isShape: true,
        object: objId,
        x: bounds.x,
        y: bounds.y,
        width: bounds.width > 0 ? bounds.width : 100,
        height: bounds.height > 0 ? bounds.height : 140,
        classDefinition: 'sap.bpm.modelling.ui.ParticipantSymbol'
      };
    }
  }

  for (const [elemId, meta] of elementMeta) {
    const shapeId = shapeByBpmn.get(elemId);
    if (!shapeId) continue;
    const bounds = originalShapeBounds.get(shapeId);
    const objId = elemId;

    if (meta.isSubProcess) {
      const proc = processes.get(meta.processId);
      const sub = proc?.subProcesses.find(s => s.id === elemId);
      const isExSub = sub?.triggeredByEvent ||
        meta.props.activityType === 'ErrorEventSubProcessTemplate' ||
        meta.props.subActivityType === 'ErrorEventSubProcessTemplate' ||
        meta.tag === 'subProcess';
      const symbols = {};
      if (sub) {
        for (const cid of sub.nodeIds) {
          const cShapeId = shapeByBpmn.get(cid);
          if (cShapeId) symbols[cShapeId] = true;
        }
      }
      contents[objId] = {
        id: objId,
        name: meta.name,
        process: meta.processId,
        customData: {
          type: 'SubProcess',
          flavor: isExSub ? 'ErrorEventSubProcessTemplate' : 'SubProcess'
        }
      };
      contents[shapeId] = {
        id: shapeId,
        isShape: true,
        object: objId,
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        symbols,
        classDefinition: 'sap.bpm.modelling.ui.SubProcessSymbol'
      };
      continue;
    }

    let classDefinition = 'sap.bpm.modelling.ui.ActivitySymbol';
    let flavor = meta.props.subActivityType || meta.props.activityType || '';

    if (meta.tag === 'endEvent') {
      classDefinition = 'sap.bpm.modelling.ui.EndEventSymbol';
    } else if (meta.tag === 'startEvent') {
      classDefinition = 'sap.bpm.modelling.ui.StartEventSymbol';
    } else if (EVENT_TAGS.has(meta.tag)) {
      classDefinition = 'sap.bpm.modelling.ui.IntermediateEventSymbol';
    } else if (GATEWAY_TAGS.has(meta.tag)) {
      classDefinition = 'sap.bpm.modelling.ui.GatewaySymbol';
    } else if (ACTIVITY_TAGS.has(meta.tag)) {
      classDefinition = 'sap.bpm.modelling.ui.ActivitySymbol';
      const isCall = meta.props.activityType === 'ProcessCallElement' ||
        meta.props.activityType === 'ProcessCall' ||
        meta.props.subActivityType === 'NonLoopingProcess' ||
        meta.props.subActivityType === 'LoopingProcess' ||
        /ProcessCall/i.test(meta.props.cmdVariantUri || '');
      if (isCall) {
        flavor = meta.props.subActivityType === 'LoopingProcess' || meta.props.activityType === 'LoopingProcess'
          ? 'LoopingProcess'
          : 'NonLoopingProcess';
      }
    }

    contents[objId] = {
      id: objId,
      name: meta.name,
      customData: flavor ? { flavor } : {}
    };
    contents[shapeId] = {
      id: shapeId,
      isShape: true,
      object: objId,
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      classDefinition
    };
  }

  const registerFlow = (flow, flowType) => {
    if (!flow.id) return;
    let edgeEl = null;
    for (const [, el] of edgeDomById) {
      if (el.getAttribute('bpmnElement') === flow.id) {
        edgeEl = el;
        break;
      }
    }
    if (!edgeEl) return;
    const edgeId = edgeEl.getAttribute('id');
    const srcAttr = edgeEl.getAttribute('sourceElement');
    const tgtAttr = edgeEl.getAttribute('targetElement');
    const sourceSymbol = (srcAttr && shapeDomById.has(srcAttr)) ? srcAttr : shapeByBpmn.get(flow.sourceRef);
    const targetSymbol = (tgtAttr && shapeDomById.has(tgtAttr)) ? tgtAttr : shapeByBpmn.get(flow.targetRef);
    if (!sourceSymbol || !targetSymbol) return;

    const wps = originalEdgeWaypoints.get(edgeId) || [];
    const objId = flow.id;
    contents[objId] = {
      id: objId,
      name: flow.name,
      classDefinition: 'sap.bpm.modelling.' + flowType
    };
    contents[edgeId] = {
      id: edgeId,
      isEdge: true,
      object: objId,
      sourceSymbol,
      targetSymbol,
      points: wps.map(p => p.join(',')).join(' '),
      classDefinition: 'sap.bpm.modelling.ui.' + flowType + 'Symbol'
    };
  };

  for (const sf of sequenceFlows) registerFlow(sf, 'SequenceFlow');
  for (const mf of messageFlows) registerFlow(mf, 'MessageFlow');

  return {
    model: { contents },
    elementMeta,
    flowMeta,
    participants,
    originalShapeBounds
  };
}

function buildPreviewSnapshot(modelContents, parsed, cfg = {}) {
  const maxLines = cfg.maxLines || 2;
  const shapes = [];
  const edges = [];

  for (const [id, item] of Object.entries(modelContents)) {
    if (item.isShape && Number.isFinite(item.x)) {
      const obj = modelContents[item.object] || {};
      const meta = parsed?.elementMeta?.get(item.object);
      const part = parsed?.participants?.get(item.object);
      const kind = obj.customData?.type === 'Pool'
        ? (obj.customData.flavor === 'LocalIntegrationProcess' ? 'lip' : 'pool')
        : obj.customData?.flavor === 'ErrorEventSubProcessTemplate'
          ? 'exsub'
          : obj.customData?.type === 'Participant'
            ? 'participant'
            : item.classDefinition === 'sap.bpm.modelling.ui.GatewaySymbol'
              ? 'gateway'
              : item.classDefinition === 'sap.bpm.modelling.ui.StartEventSymbol'
                ? 'start'
                : item.classDefinition === 'sap.bpm.modelling.ui.EndEventSymbol'
                  ? 'end'
                  : item.classDefinition === 'sap.bpm.modelling.ui.IntermediateEventSymbol'
                    ? 'event'
                    : 'activity';

      let wrappedLines = [];
      if (kind === 'activity') {
        const w = wordWrapText(obj.name || '', Math.max(20, item.width - 16), 12 * maxLines);
        wrappedLines = [...w.lines];
        if (w.isLinesClipped && wrappedLines.length) {
          wrappedLines[wrappedLines.length - 1] = wrappedLines[wrappedLines.length - 1].replace(/.{0,2}$/, '') + '…';
        }
      }

      shapes.push({
        id,
        bpmnId: item.object,
        name: obj.name || '',
        kind,
        badge: part ? (part.iflType === 'EndpointSender' ? 'Sender' : 'Receiver') : inferStepBadge(meta, obj),
        script: meta?.props?.script || '',
        calledProcess: meta?.props?.processId || '',
        wrappedLines,
        x: Math.round(item.x * 100) / 100,
        y: Math.round(item.y * 100) / 100,
        width: Math.round(item.width * 100) / 100,
        height: Math.round(item.height * 100) / 100
      });
    } else if (item.isEdge && item.points) {
      const obj = modelContents[item.object] || {};
      const fmeta = parsed?.flowMeta?.get(item.object);
      edges.push({
        id,
        bpmnId: item.object,
        name: obj.name || '',
        kind: item.classDefinition === 'sap.bpm.modelling.ui.MessageFlowSymbol' ? 'message' : 'sequence',
        adapter: fmeta?.props?.ComponentType || '',
        points: parsePoints(item.points)
      });
    }
  }

  const xs = shapes.flatMap(s => [s.x, s.x + s.width]);
  const ys = shapes.flatMap(s => [s.y, s.y + s.height]);
  const bounds = xs.length
    ? {
        minX: Math.round(Math.min(...xs)),
        minY: Math.round(Math.min(...ys)),
        maxX: Math.round(Math.max(...xs)),
        maxY: Math.round(Math.max(...ys)),
        width: Math.round(Math.max(...xs) - Math.min(...xs)),
        height: Math.round(Math.max(...ys) - Math.min(...ys))
      }
    : { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };

  return { shapes, edges, bounds };
}

module.exports = {
  parseIflwToModel,
  buildPreviewSnapshot
};
