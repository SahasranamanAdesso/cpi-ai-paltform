/**
 * Deterministic SAP CPI iFlow Importer & Reverse Parser (.zip / .iflw -> compilerJson).
 *
 * Supports:
 *   1. Listing and pulling design-time artifacts (.zip) directly from an SAP CPI tenant.
 *   2. Parsing arbitrary CPI .zip / .iflw packages into diagram SVG + XML (view + auto-arrange).
 *   3. Deterministically reverse-parsing supported components & adapters into compilerJson
 *      when all constructs map cleanly to @cpi-ai/compiler, or falling back gracefully to
 *      preserved read-only/re-push mode when unsupported SAP constructs are present.
 */

const path = require("path");
const AdmZip = require("adm-zip");
const { DOMParser } = require("@xmldom/xmldom");
const { fromJson, compileToZip, arrangeIflowZip, arrangeIflwXml } = require("@cpi-ai/compiler");
const { readGeneratedZip } = require("./generated-zip");
const { inspectFlowFile } = require("./lib/iflow-viewer");
const { buildNodeMap } = require("./flow-editor");

function childElements(el, localName) {
  const out = [];
  if (!el || !el.childNodes) {
    return out;
  }
  for (let i = 0; i < el.childNodes.length; i++) {
    const n = el.childNodes[i];
    if (n.nodeType === 1 && (!localName || n.localName === localName)) {
      out.push(n);
    }
  }
  return out;
}

function readExtensionProps(el) {
  const out = {};
  const ext = childElements(el, "extensionElements")[0];
  if (!ext) {
    return out;
  }
  for (const prop of childElements(ext, "property")) {
    const key = childElements(prop, "key")[0]?.textContent?.trim() || "";
    const val = childElements(prop, "value")[0]?.textContent ?? "";
    if (key) {
      out[key] = val;
    }
  }
  return out;
}

function cleanStr(v) {
  if (v === undefined || v === null) {
    return undefined;
  }
  const s = String(v).trim();
  if (!s || s === "undefined" || s === "null") {
    return undefined;
  }
  return s;
}

function cleanNum(v) {
  const s = cleanStr(v);
  if (!s) {
    return undefined;
  }
  if (/^\{\{.*\}\}$/.test(s)) {
    return s;
  }
  const n = Number(s);
  return Number.isNaN(n) ? undefined : n;
}

function cleanBool(v) {
  const s = cleanStr(v);
  if (!s) {
    return undefined;
  }
  if (/^\{\{.*\}\}$/.test(s)) {
    return s;
  }
  if (s === "true" || s === "1") {
    return true;
  }
  if (s === "false" || s === "0") {
    return false;
  }
  return undefined;
}

function pickDefined(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== "") {
      out[k] = v;
    }
  }
  return out;
}

function basenameOf(p) {
  const s = cleanStr(p);
  if (!s) {
    return undefined;
  }
  return s.split("/").pop();
}

function parseManifestFlowName(manifestText) {
  if (!manifestText) {
    return null;
  }
  const nameMatch = /^Bundle-Name:\s*(.+)$/m.exec(manifestText);
  if (nameMatch?.[1]?.trim()) {
    return nameMatch[1].trim();
  }
  const symMatch = /^Bundle-SymbolicName:\s*([^;\r\n]+)/m.exec(manifestText);
  return symMatch?.[1]?.trim() || null;
}

function parsePropertiesFile(text) {
  const out = {};
  if (!text) {
    return out;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) {
      continue;
    }
    const idx = line.indexOf("=");
    if (idx > 0) {
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (k) {
        out[k] = v;
      }
    }
  }
  return out;
}

function decodeContentModifierTable(tableXml) {
  const raw = cleanStr(tableXml);
  if (!raw || !raw.includes("<row")) {
    return [];
  }
  try {
    const wrapped = new DOMParser().parseFromString(`<rows>${raw}</rows>`, "text/xml");
    const rows = Array.from(wrapped.getElementsByTagName("row"));
    return rows.map((row) => {
      const entry = {};
      for (const cell of childElements(row, "cell")) {
        const id = cell.getAttribute("id");
        const val = cell.textContent ?? "";
        if (id === "Name") entry.name = val;
        else if (id === "Value") entry.value = val;
        else if (id === "Type") entry.type = val || "constant";
        else if (id === "Datatype" && val) entry.dataType = val;
      }
      return entry;
    }).filter((e) => e.name);
  } catch {
    return [];
  }
}

function inferAdapterType(props) {
  const rawType = cleanStr(props.ComponentType);
  if (rawType) {
    const map = {
      HCIOData: "OData",
      IDOC: "IDoc"
    };
    return map[rawType] || rawType;
  }
  const uri = cleanStr(props.cmdVariantUri) || "";
  const m = /cname::(?:sap:)?([^/]+)/i.exec(uri);
  if (m) {
    const c = m[1];
    if (c === "HCIOData") return "OData";
    if (c === "IDOC") return "IDoc";
    return c;
  }
  return null;
}

const ADAPTER_EXTRACTORS = {
  "HTTP:Sender": (p) => pickDefined({
    name: cleanStr(p.Name),
    address: cleanStr(p.urlPath || p.address),
    allowedMethods: cleanStr(p.allowedMethods),
    authentication: cleanStr(p.senderAuthType || p.authentication),
    userRole: cleanStr(p.userRole),
    system: cleanStr(p.system)
  }),
  "HTTPS:Sender": (p) => ADAPTER_EXTRACTORS["HTTP:Sender"](p),
  "HTTP:Receiver": (p) => {
    const baseUrl = cleanStr(p.httpAddressWithoutQuery || p.url);
    const query = cleanStr(p.httpAddressQuery);
    const fullUrl = baseUrl && query ? `${baseUrl}?${query.replace(/^\?/, "")}` : baseUrl;
    return pickDefined({
      name: cleanStr(p.Name),
      url: fullUrl || "",
      method: cleanStr(p.httpMethod),
      authentication: cleanStr(p.authenticationMethod),
      credentialName: cleanStr(p.credentialName),
      timeout: cleanNum(p.httpRequestTimeout),
      system: cleanStr(p.system)
    });
  },
  "HTTPS:Receiver": (p) => ADAPTER_EXTRACTORS["HTTP:Receiver"](p),
  "OData:Sender": (p) => pickDefined({
    name: cleanStr(p.Name),
    resourcePath: cleanStr(p.odataResourcePath),
    version: cleanStr(p.MessageProtocol)?.includes("4") ? "V4" : "V2",
    pollingInterval: cleanNum(p.pollingInterval),
    filter: cleanStr(p.odataFilter)
  }),
  "OData:Receiver": (p) => pickDefined({
    name: cleanStr(p.Name),
    resourcePath: cleanStr(p.odataResourcePath),
    operation: cleanStr(p.odataOperationType),
    version: cleanStr(p.MessageProtocol)?.includes("4") ? "V4" : "V2",
    filter: cleanStr(p.odataFilter),
    address: cleanStr(p.address)
  }),
  "SFTP:Sender": (p) => pickDefined({
    name: cleanStr(p.Name),
    host: cleanStr(p.host),
    directory: cleanStr(p.path || p.directory),
    filePattern: cleanStr(p.fileName),
    port: cleanNum(p.port),
    credentialName: cleanStr(p.credential_name || p.credentialName)
  }),
  "SFTP:Receiver": (p) => pickDefined({
    name: cleanStr(p.Name),
    host: cleanStr(p.host),
    directory: cleanStr(p.directory || p.path),
    fileName: cleanStr(p.fileName),
    port: cleanNum(p.port),
    credentialName: cleanStr(p.credential_name || p.credentialName),
    fileExists: cleanStr(p.fileExists)
  }),
  "SOAP:Sender": (p) => pickDefined({
    name: cleanStr(p.Name),
    address: cleanStr(p.address)
  }),
  "SOAP:Receiver": (p) => pickDefined({
    name: cleanStr(p.Name),
    url: cleanStr(p.url),
    soapAction: cleanStr(p.soapAction),
    soapVersion: cleanStr(p.soapVersion)
  }),
  "IDoc:Sender": (p) => pickDefined({
    name: cleanStr(p.Name),
    address: cleanStr(p.address),
    credentialName: cleanStr(p.credentialName)
  }),
  "IDoc:Receiver": (p) => pickDefined({
    name: cleanStr(p.Name),
    address: cleanStr(p.address),
    credentialName: cleanStr(p.credentialName),
    locationId: cleanStr(p.locationID),
    sapMessageIdDetermination: cleanStr(p.SapMessageIdDetermination)
  }),
  "JDBC:Receiver": (p) => pickDefined({
    name: cleanStr(p.Name),
    system: cleanStr(p.system),
    dataSourceAlias: cleanStr(p.alias),
    connectionTimeout: cleanNum(p.connectionTimeout),
    queryTimeout: cleanNum(p.queryTimeout),
    maxRecords: cleanNum(p.pageSize),
    batchMode: cleanBool(p.batchMode),
    batchOperation: cleanStr(p.batchOperation)
  }),
  "ProcessDirect:Sender": (p) => pickDefined({
    name: cleanStr(p.Name),
    system: cleanStr(p.system),
    address: cleanStr(p.address)
  }),
  "ProcessDirect:Receiver": (p) => pickDefined({
    name: cleanStr(p.Name),
    system: cleanStr(p.system),
    address: cleanStr(p.address)
  }),
  "RFC:Receiver": (p) => pickDefined({
    name: cleanStr(p.Name),
    system: cleanStr(p.system),
    destination: cleanStr(p.destination),
    transactioncommit: cleanBool(p.transactioncommit),
    newConnection: cleanBool(p.newConnection)
  }),
  "JMS:Sender": (p) => pickDefined({
    name: cleanStr(p.Name),
    system: cleanStr(p.system),
    queueName: cleanStr(p.QueueName_inbound),
    numberConcurrentProcesses: cleanNum(p.NumberConcurrentProcesses),
    maxRetryInterval: cleanNum(p.MaxRetryInterval),
    useDeadLetterQueue: cleanBool(p.useDeadLetterQueue),
    exponentialBackoff: cleanBool(p.ExponentialBackoff),
    retryInterval: cleanNum(p.RetryInterval)
  }),
  "JMS:Receiver": (p) => pickDefined({
    name: cleanStr(p.Name),
    system: cleanStr(p.system),
    queueName: cleanStr(p.QueueName_outbound),
    useMessageCompression: cleanBool(p.UseMessageCompression),
    encryptMessage: cleanBool(p.EncryptMessage),
    retentionThresholdAlerting: cleanNum(p.RetentionThresholdAlerting),
    expirationPeriod: cleanNum(p.ExpirationPeriod),
    transferExchangeProperties: cleanBool(p.TransferExchangeProperties)
  }),
  "AMQP:Sender": (p) => pickDefined({
    name: cleanStr(p.Name),
    system: cleanStr(p.system),
    destinationName: cleanStr(p.destinationName),
    host: cleanStr(p.host),
    port: cleanNum(p.port),
    path: cleanStr(p.path),
    authentication: cleanStr(p.authentication),
    credentialName: cleanStr(p.credentialName),
    connectWithTLS: cleanBool(p.connectWithTLS),
    disableReplyTo: cleanBool(p.disableReplyTo),
    numberConcurrentProcesses: cleanNum(p.NumberConcurrentProcesses),
    maxRetries: cleanNum(p.maxRetries),
    queuePrefetch: cleanNum(p.queuePrefetch),
    consumeExpiredMessages: cleanBool(p.consumeExpiredMessages),
    deliveryState: cleanStr(p.deliveryState)
  })
};

function mapAdapter(props, direction, unsupported) {
  const type = inferAdapterType(props);
  if (!type) {
    unsupported.push(`${direction} adapter with unknown ComponentType`);
    return null;
  }
  const extractor = ADAPTER_EXTRACTORS[`${type}:${direction}`];
  if (!extractor) {
    unsupported.push(`Unsupported ${direction} adapter "${type}"`);
    return null;
  }
  return { type, config: extractor(props) };
}

function mapMidFlowCall(id, name, mfProps, unsupported) {
  const type = inferAdapterType(mfProps);
  if (type === "HTTP" || type === "HTTPS") {
    const baseUrl = cleanStr(mfProps.httpAddressWithoutQuery || mfProps.url);
    const query = cleanStr(mfProps.httpAddressQuery);
    const fullUrl = baseUrl && query ? `${baseUrl}?${query.replace(/^\?/, "")}` : baseUrl;
    return {
      id,
      type: "HttpCall",
      config: pickDefined({
        name,
        system: cleanStr(mfProps.system),
        url: fullUrl || "",
        method: cleanStr(mfProps.httpMethod),
        authentication: cleanStr(mfProps.authenticationMethod),
        credentialName: cleanStr(mfProps.credentialName),
        timeout: cleanNum(mfProps.httpRequestTimeout),
        allowedRequestHeaders: cleanStr(mfProps.allowedRequestHeaders),
        allowedResponseHeaders: cleanStr(mfProps.allowedResponseHeaders),
        channelName: cleanStr(mfProps.Name)
      })
    };
  }
  if (type === "JDBC") {
    return {
      id,
      type: "JdbcCall",
      config: pickDefined({
        name,
        system: cleanStr(mfProps.system),
        dataSourceAlias: cleanStr(mfProps.alias),
        connectionTimeout: cleanNum(mfProps.connectionTimeout),
        queryTimeout: cleanNum(mfProps.queryTimeout),
        maxRecords: cleanNum(mfProps.pageSize),
        batchMode: cleanBool(mfProps.batchMode),
        batchOperation: cleanStr(mfProps.batchOperation)
      })
    };
  }
  if (type === "ProcessDirect") {
    return {
      id,
      type: "ProcessDirectCall",
      config: pickDefined({
        name,
        system: cleanStr(mfProps.system),
        address: cleanStr(mfProps.address)
      })
    };
  }
  unsupported.push(`Unsupported Request Reply adapter "${type || "unknown"}" on step "${name || id}"`);
  return null;
}

function mapProcessStep(el, { messageFlowsBySource, sequenceFlows, unsupported }) {
  const tag = el.localName;
  const id = el.getAttribute("id");
  const name = el.getAttribute("name") || id;
  const props = readExtensionProps(el);
  const act = cleanStr(props.activityType) || "";
  const subAct = cleanStr(props.subActivityType) || "";
  const uri = cleanStr(props.cmdVariantUri) || "";

  if (tag === "serviceTask" && act === "ExternalCall") {
    const mf = messageFlowsBySource.get(id);
    if (!mf) {
      unsupported.push(`ServiceTask "${name}" has no linked receiver messageFlow`);
      return null;
    }
    return mapMidFlowCall(id, name, readExtensionProps(mf), unsupported);
  }

  if (tag === "exclusiveGateway" || act === "ExclusiveGateway") {
    const defaultFlowId = el.getAttribute("default") || "";
    const outgoing = sequenceFlows.filter((sf) => sf.sourceRef === id);
    const routes = [];
    let defaultRoute = null;

    for (const sf of outgoing) {
      const condEl = childElements(sf.el, "conditionExpression")[0];
      const condText = condEl ? cleanStr(condEl.textContent) : null;
      const isDefault = sf.id === defaultFlowId || /^default$/i.test(sf.name || "") || !condText;
      if (isDefault && !defaultRoute) {
        defaultRoute = { target: sf.targetRef };
      } else {
        routes.push({ condition: condText || "true", target: sf.targetRef });
      }
    }

    return {
      id,
      type: "Router",
      config: pickDefined({
        name,
        routes,
        defaultRoute
      })
    };
  }

  if (tag === "parallelGateway" || act === "Multicast") {
    return { id, type: "Multicast", config: pickDefined({ name }) };
  }

  if (act === "Enricher" || uri.includes("cname::Enricher")) {
    const headers = decodeContentModifierTable(props.headerTable);
    const properties = decodeContentModifierTable(props.propertyTable);
    const wrapContent = cleanStr(props.wrapContent);
    const cfg = pickDefined({
      name,
      headers: headers.length ? headers : undefined,
      properties: properties.length ? properties : undefined
    });
    if (wrapContent !== undefined) {
      cfg.wrapContent = wrapContent;
      cfg.bodyType = cleanStr(props.bodyType) || "constant";
    }
    return { id, type: "ContentModifier", config: cfg };
  }

  if (act === "Script" && (subAct === "GroovyScript" || uri.includes("GroovyScript"))) {
    return {
      id,
      type: "GroovyScript",
      config: pickDefined({
        name,
        scriptName: cleanStr(props.scriptName || props.script)
      })
    };
  }

  if (act === "DBstorage") {
    return {
      id,
      type: "DataStore",
      config: pickDefined({
        name,
        storageName: cleanStr(props.storageName),
        operation: cleanStr(props.operation) || "put",
        entryId: cleanStr(props.entryId),
        visibility: cleanStr(props.visibility),
        encrypt: cleanBool(props.encrypt),
        expire: cleanNum(props.expire)
      })
    };
  }

  if (act === "Splitter") {
    return {
      id,
      type: "Splitter",
      config: pickDefined({
        name,
        expression: cleanStr(props.splitExprValue),
        expressionType: cleanStr(props.exprType),
        streaming: cleanBool(props.Streaming),
        parallelProcessing: cleanBool(props.ParallelProcessing),
        stopOnException: cleanBool(props.StopOnExecution)
      })
    };
  }

  if (act === "Gather") {
    return {
      id,
      type: "Gather",
      config: pickDefined({
        name,
        aggregationAlgorithm: cleanStr(props.aggregationAlgorithm),
        messageType: cleanStr(props.messageType),
        targetXPath: cleanStr(props.targetXPath),
        sourceXPath: cleanStr(props.sourceXPath)
      })
    };
  }

  if (act === "Mapping" && (subAct === "XSLTMapping" || uri.includes("XSLTMapping"))) {
    return {
      id,
      type: "XsltMapping",
      config: pickDefined({
        name,
        mappingName: cleanStr(props.mappingName) || basenameOf(props.mappinguri),
        outputFormat: cleanStr(props.mappingoutputformat)
      })
    };
  }

  if (act === "Mapping" && (props.mappingType === "MessageMapping" || uri.includes("MessageMapping"))) {
    const mmapBase = cleanStr(props.mappingname);
    return {
      id,
      type: "MessageMapping",
      config: pickDefined({
        name,
        mappingName: basenameOf(props.mappinguri) || (mmapBase ? `${mmapBase}.mmap` : undefined)
      })
    };
  }

  if (act === "XmlValidator" || uri.includes("XmlValidator")) {
    return {
      id,
      type: "XmlValidator",
      config: pickDefined({
        name,
        xsd: cleanStr(props.xsd),
        preventException: cleanBool(props.preventException)
      })
    };
  }

  if (act === "ProcessCallElement" || uri.includes("LoopingProcess") || uri.includes("NonLoopingProcess")) {
    return {
      id,
      type: "ProcessCall",
      config: pickDefined({
        name,
        processId: cleanStr(props.processId),
        looping: subAct === "LoopingProcess" || uri.includes("LoopingProcess")
      })
    };
  }

  unsupported.push(`Unsupported BPMN step "${name}" (${tag}${act ? ` / ${act}` : ""})`);
  return null;
}

function parseContainerProcess(procEl, { messageFlowsBySource, unsupported, receiverRef }) {
  const startEvents = childElements(procEl, "startEvent");
  const endEvents = childElements(procEl, "endEvent");
  const startEl = startEvents[0];
  const endEl = endEvents[0];
  const startId = startEl?.getAttribute("id");
  const endId = endEl?.getAttribute("id");

  for (const se of startEvents) {
    if (childElements(se, "timerEventDefinition").length) {
      unsupported.push(`Timer Start Event "${se.getAttribute("name") || se.getAttribute("id")}"`);
    }
  }

  const sequenceFlows = childElements(procEl, "sequenceFlow").map((sf) => ({
    el: sf,
    id: sf.getAttribute("id"),
    name: sf.getAttribute("name") || "",
    sourceRef: sf.getAttribute("sourceRef"),
    targetRef: sf.getAttribute("targetRef")
  }));

  const stepTags = new Set([
    "callActivity",
    "serviceTask",
    "scriptTask",
    "exclusiveGateway",
    "parallelGateway",
    "inclusiveGateway",
    "task",
    "sendTask",
    "receiveTask"
  ]);

  const components = [];
  const exSubprocesses = [];

  for (const ch of childElements(procEl)) {
    const tag = ch.localName;
    if (tag === "subProcess") {
      const triggeredByEvent = ch.getAttribute("triggeredByEvent") === "true";
      const subProps = readExtensionProps(ch);
      if (
        triggeredByEvent ||
        subProps.activityType === "ExceptionSubprocess" ||
        subProps.activityType === "ErrorEventSubProcessTemplate"
      ) {
        const subParsed = parseContainerProcess(ch, { messageFlowsBySource, unsupported, receiverRef: null });
        exSubprocesses.push({
          id: ch.getAttribute("id"),
          name: ch.getAttribute("name") || "Exception Subprocess",
          components: subParsed.components
        });
      } else {
        unsupported.push(`Nested subProcess "${ch.getAttribute("name") || ch.getAttribute("id")}"`);
      }
      continue;
    }

    if (!stepTags.has(tag)) {
      continue;
    }

    const mapped = mapProcessStep(ch, { messageFlowsBySource, sequenceFlows, unsupported });
    if (mapped) {
      components.push(mapped);
    }
  }

  const normalizeEndpoint = (ref, isEnd) => {
    if (ref === startId) {
      return "sender";
    }
    if (isEnd && ref === endId) {
      return receiverRef ? "receiver" : null;
    }
    return ref;
  };

  const connections = [];
  for (const sf of sequenceFlows) {
    const from = normalizeEndpoint(sf.sourceRef, false);
    const to = normalizeEndpoint(sf.targetRef, true);
    if (from && to && from !== to) {
      connections.push({ from, to });
    }
  }

  return {
    startId,
    endId,
    startEventName: cleanStr(startEl?.getAttribute("name")),
    endEventName: cleanStr(endEl?.getAttribute("name")),
    components,
    connections,
    exceptionSubprocesses: exSubprocesses
  };
}

/**
 * Deterministically converts an SAP CPI .iflw XML document (+ extracted ZIP resources)
 * into compilerJson, tracking any unsupported SAP BPMN elements separately.
 */
function reverseParseIflw(iflwXml, { flowName, resources = [], externalizedParameters = {} } = {}) {
  const doc = new DOMParser().parseFromString(iflwXml, "text/xml");
  const unsupported = [];

  const collaboration = doc.getElementsByTagNameNS("*", "collaboration")[0];
  const participants = collaboration ? childElements(collaboration, "participant") : [];
  const messageFlows = collaboration ? childElements(collaboration, "messageFlow") : [];

  const processes = Array.from(doc.getElementsByTagNameNS("*", "process"));
  if (!processes.length) {
    throw new Error("No <bpmn2:process> element found in .iflw file.");
  }

  const mainProcess =
    processes.find((p) => p.getAttribute("id") === "Process_1") ||
    processes.find((p) => {
      const props = readExtensionProps(p);
      return props.processType !== "directCall" && !(props.cmdVariantUri || "").includes("LocalIntegrationProcess");
    }) ||
    processes[0];

  const mainStartId = childElements(mainProcess, "startEvent")[0]?.getAttribute("id");
  const mainEndId = childElements(mainProcess, "endEvent")[0]?.getAttribute("id");

  const messageFlowsBySource = new Map();
  let senderMf = null;
  let receiverMf = null;

  for (const mf of messageFlows) {
    const src = mf.getAttribute("sourceRef");
    const tgt = mf.getAttribute("targetRef");
    if (tgt === mainStartId || src === "Participant_1") {
      senderMf = mf;
    } else if (src === mainEndId || tgt === "Participant_2") {
      receiverMf = mf;
    } else if (src) {
      messageFlowsBySource.set(src, mf);
    }
  }

  const sender = senderMf
    ? mapAdapter(readExtensionProps(senderMf), "Sender", unsupported)
    : null;
  const receiver = receiverMf
    ? mapAdapter(readExtensionProps(receiverMf), "Receiver", unsupported)
    : null;

  const mainParsed = parseContainerProcess(mainProcess, {
    messageFlowsBySource,
    unsupported,
    receiverRef: Boolean(receiver)
  });

  const subProcesses = [];
  for (const proc of processes) {
    if (proc === mainProcess) {
      continue;
    }
    const subParsed = parseContainerProcess(proc, {
      messageFlowsBySource,
      unsupported,
      receiverRef: null
    });
    subProcesses.push({
      id: proc.getAttribute("id"),
      name: proc.getAttribute("name") || proc.getAttribute("id"),
      components: subParsed.components
    });
  }

  // Remap Router targets pointing at mainEndId -> 'receiver' (if receiver exists) or strip if unmapped
  for (const comp of mainParsed.components) {
    if (comp.type !== "Router" || !comp.config) {
      continue;
    }
    const mapTarget = (t) => (t === mainParsed.endId ? (receiver ? "receiver" : t) : t);
    if (Array.isArray(comp.config.routes)) {
      comp.config.routes = comp.config.routes
        .map((r) => ({ ...r, target: mapTarget(r.target) }))
        .filter((r) => r.target && r.target !== mainParsed.endId);
    }
    if (comp.config.defaultRoute?.target) {
      comp.config.defaultRoute.target = mapTarget(comp.config.defaultRoute.target);
      if (comp.config.defaultRoute.target === mainParsed.endId && !receiver) {
        delete comp.config.defaultRoute;
      }
    }
  }

  const compilerJson = pickDefined({
    name: flowName || cleanStr(participants.find((p) => p.getAttribute("processRef") === mainProcess.getAttribute("id"))?.getAttribute("name")) || "Imported_Flow",
    sender,
    receiver,
    startEventName: mainParsed.startEventName,
    endEventName: mainParsed.endEventName,
    components: mainParsed.components,
    connections: mainParsed.connections,
    subProcesses: subProcesses.length ? subProcesses : undefined,
    exceptionSubprocesses: mainParsed.exceptionSubprocesses.length ? mainParsed.exceptionSubprocesses : undefined,
    resources: resources.length ? resources : undefined,
    externalizedParameters: Object.keys(externalizedParameters).length ? externalizedParameters : undefined
  });

  return {
    compilerJson,
    unsupported
  };
}

/**
 * Extracts all ZIP resources + metadata and parses the flow into either:
 *   - mode: "editable" (full compilerJson + nodeMap ready for Inspector & AI Update)
 *   - mode: "readonly" (diagram + XML + optional auto-arrange + original/arranged ZIP)
 */
async function importIflowArchive(buffer, { fileName = "ImportedFlow.zip", autoArrange = true } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error("Empty import payload.");
  }

  const isXmlFile = /\.iflw$/i.test(fileName) || buffer.slice(0, 64).toString("utf8").trim().startsWith("<");
  const warnings = [];
  let workingZipBuffer = null;
  let iflwXml = "";
  let flowName = path.basename(fileName, path.extname(fileName)) || "Imported_Flow";
  const resources = [];
  let externalizedParameters = {};

  if (isXmlFile) {
    iflwXml = buffer.toString("utf8");
    if (autoArrange) {
      try {
        const arranged = arrangeIflwXml(iflwXml);
        const arrangedXml = typeof arranged === "string" ? arranged : arranged?.xml;
        if (typeof arrangedXml === "string" && arrangedXml.trim()) {
          iflwXml = arrangedXml;
        }
        if (Array.isArray(arranged?.report?.warnings)) {
          warnings.push(...arranged.report.warnings);
        }
      } catch (err) {
        warnings.push(`Auto-arrange skipped: ${err.message}`);
      }
    }
  } else {
    let zip = new AdmZip(buffer);
    workingZipBuffer = buffer;
    if (autoArrange) {
      try {
        const arranged = await arrangeIflowZip(buffer);
        const rawOut = Buffer.isBuffer(arranged) ? arranged : arranged?.zipBuffer;
        if (rawOut) {
          const arrangedBuf = Buffer.isBuffer(rawOut) ? rawOut : Buffer.from(rawOut);
          zip = new AdmZip(arrangedBuf);
          workingZipBuffer = arrangedBuf;
        }
        if (Array.isArray(arranged?.warnings)) {
          warnings.push(...arranged.warnings);
        }
      } catch (err) {
        warnings.push(`Auto-arrange skipped: ${err.message}`);
      }
    }

    const entries = zip.getEntries();
    const iflwEntry = entries.find((e) => !e.isDirectory && /\.iflw$/i.test(e.entryName));
    if (!iflwEntry) {
      throw new Error("The ZIP archive does not contain a .iflw integration flow definition.");
    }
    iflwXml = iflwEntry.getData().toString("utf8");

    const manifestEntry = entries.find((e) => e.entryName === "META-INF/MANIFEST.MF");
    if (manifestEntry) {
      const parsedName = parseManifestFlowName(manifestEntry.getData().toString("utf8"));
      if (parsedName) {
        flowName = parsedName;
      }
    }

    const propEntry = entries.find((e) => e.entryName === "src/main/resources/parameters.prop");
    if (propEntry) {
      externalizedParameters = parsePropertiesFile(propEntry.getData().toString("utf8"));
    }

    const resourceDirs = [
      { prefix: "src/main/resources/script/", type: "groovy" },
      { prefix: "src/main/resources/mapping/", type: "mapping" },
      { prefix: "src/main/resources/xsd/", type: "xsd" },
      { prefix: "src/main/resources/xslt/", type: "xslt" }
    ];
    for (const entry of entries) {
      if (entry.isDirectory) {
        continue;
      }
      const dirMatch = resourceDirs.find((d) => entry.entryName.startsWith(d.prefix));
      if (!dirMatch) {
        continue;
      }
      const base = path.basename(entry.entryName);
      const inferredType = /\.xsl$/i.test(base)
        ? "xslt"
        : (/\.xsd$/i.test(base) ? "xsd" : (/\.mmap$/i.test(base) ? "mapping" : dirMatch.type));
      resources.push({
        name: base,
        type: inferredType,
        content: entry.getData().toString("utf8")
      });
    }
  }

  const parsed = reverseParseIflw(iflwXml, { flowName, resources, externalizedParameters });
  const unsupported = [...parsed.unsupported];
  let mode = "readonly";
  let compilerJson = null;
  let nodeMap = {};
  let finalZipBuffer = workingZipBuffer;
  let previewResult = null;

  if (unsupported.length === 0) {
    try {
      const flow = fromJson(parsed.compilerJson);
      if (isXmlFile) {
        const compiled = await compileToZip(flow);
        finalZipBuffer = Buffer.isBuffer(compiled) ? compiled : Buffer.from(compiled);
      }
      compilerJson = parsed.compilerJson;
      previewResult = finalZipBuffer
        ? readGeneratedZip(finalZipBuffer, `${flow.name}.zip`, { includeSvg: true })
        : null;
      nodeMap = buildNodeMap(flow, compilerJson, previewResult?.preview?.xml || iflwXml);
      mode = "editable";
    } catch (err) {
      unsupported.push(`Reverse-parsed flow is not yet editable by compiler (${err.message})`);
    }
  }

  if (!previewResult) {
    if (finalZipBuffer) {
      previewResult = readGeneratedZip(finalZipBuffer, fileName, { includeSvg: true });
    } else {
      try {
        const inspected = inspectFlowFile(Buffer.from(iflwXml, "utf8"), { fileName, includeSvg: true });
        const first = inspected.iflows?.[0];
        previewResult = {
          preview: first ? { name: first.name || flowName, svg: first.svg, snapshot: first.snapshot, xml: iflwXml } : null,
          warnings: []
        };
      } catch (err) {
        previewResult = {
          preview: { name: flowName, svg: null, snapshot: null, xml: iflwXml },
          warnings: [`Diagram preview skipped: ${err.message}`]
        };
      }
    }
  }

  return {
    mode,
    flowName: parsed.compilerJson?.name || flowName,
    fileName: `${(parsed.compilerJson?.name || flowName).replace(/\s+/g, "_")}.zip`,
    compilerJson,
    nodeMap,
    unsupported,
    warnings: [...warnings, ...(previewResult?.warnings || [])],
    zipBase64: finalZipBuffer ? finalZipBuffer.toString("base64") : null,
    preview: previewResult?.preview || null
  };
}

/**
 * Lists all design-time artifacts inside a CPI Integration Package.
 */
async function listPackageArtifacts(deployer, packageId) {
  if (!packageId || !String(packageId).trim()) {
    throw new Error("packageId is required.");
  }
  const encodedPkg = encodeURIComponent(String(packageId).trim().replace(/'/g, "''"));
  const response = await deployer._request({
    method: "GET",
    url: `/api/v1/IntegrationPackages('${encodedPkg}')/IntegrationDesigntimeArtifacts`,
    headers: { Accept: "application/json" }
  });
  const body = response.data || {};
  const list = Array.isArray(body.value)
    ? body.value
    : (Array.isArray(body.d?.results) ? body.d.results : []);

  return list
    .map((item) => ({
      id: item.Id,
      name: item.Name || item.Id,
      version: item.Version || "Active",
      packageId: item.PackageId || packageId,
      modifiedBy: item.ModifiedBy || "",
      modifiedAt: item.ModifiedAt || ""
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Downloads a design-time artifact ZIP binary directly from SAP CPI.
 */
async function pullArtifactFromCpi(deployer, { artifactId, version = "active" }) {
  if (!artifactId || !String(artifactId).trim()) {
    throw new Error("artifactId is required.");
  }
  const cleanId = encodeURIComponent(String(artifactId).trim().replace(/'/g, "''"));
  const cleanVer = encodeURIComponent(String(version || "active").trim().replace(/'/g, "''"));
  const response = await deployer._request({
    method: "GET",
    url: `/api/v1/IntegrationDesigntimeArtifacts(Id='${cleanId}',Version='${cleanVer}')/$value`,
    responseType: "arraybuffer",
    headers: { Accept: "application/zip, application/octet-stream" }
  });
  return Buffer.from(response.data);
}

module.exports = {
  importIflowArchive,
  reverseParseIflw,
  listPackageArtifacts,
  pullArtifactFromCpi
};
