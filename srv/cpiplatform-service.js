const cds = require("@sap/cds");
const axios = require("axios");
const { Readable } = require("stream");
const fs = require("fs");
const path = require("path");

const {
  fromJson,
  validate,
  compileToZip,
  compileToZipWithReport,
  getRequiredInputs,
  applyInputs,
  withDraftPlaceholders
} = require("@cpi-ai/compiler");

// Not provided by @cpi-ai/compiler: credentials from the prompt are
// handled by the platform itself (see srv/security-material.js)
const {
  extractSecurityMaterial,
  redactSecurityMaterial
} = require("./security-material");

const tenant = require("./cpi-tenant");
const { CpiDeployer } = require("@david10ten/deployer");
const {
  nextSemanticVersion,
  validateArtifactName,
  normalizeVersionRequest,
  fetchTenantArtifactVersion
} = require("./cpi-versioning");
const {
  importIflowArchive,
  listPackageArtifacts,
  pullArtifactFromCpi
} = require("./iflow-importer");
const { readGeneratedZip } = require("./generated-zip");
const { inspectFlowFile } = require("./lib/iflow-viewer");

const {
  parseImages,
  buildUserContent
} = require("./image-validation");

const {
  AVAILABLE_MODELS,
  SLOTS,
  normalizeUrl,
  readSlot,
  getAiHubConfigs,
  resolveSlotInput,
  validateSlot
} = require("./ai-hub-config");

const {
  buildNodeMap,
  getEditorSchema,
  buildRefinePrompt,
  buildRefineXmlPrompt
} = require("./flow-editor");

module.exports = cds.service.impl(function () {

  // ============================================================
  // COMPILER CAPABILITIES
  // ============================================================

  function getCompilerCapabilities() {

    try {

      const compiler =
        require("@cpi-ai/compiler");

      if (
        typeof compiler.getCapabilities === "function"
      ) {
        return compiler.getCapabilities();
      }

      /*
       * Fallback contract.
       * The compiler remains the final authority.
       */
      return {
        format: "IFlowJson",

        adapters: [
          "HTTP",
          "HTTPS",
          "OData",
          "SFTP",
          "SOAP",
          "IDoc"
        ],

        components: [
          "ContentModifier",
          "Router",
          "GroovyScript",
          "DataStore",
          "Multicast",
          "Splitter",
          "Gather",
          "MessageMapping",
          "XmlValidator",
          "XsltMapping",
          "ProcessCall"
        ],

        resources: {
          type: [
            "groovy",
            "mapping",
            "xsd",
            "xslt"
          ],
          schema: {
            type: "string",
            name: "string",
            content: "string"
          },
          required: [
            "type",
            "name",
            "content"
          ]
        },

        rules: {
          unknownTypes: "forbidden",
          inventedTypes: "forbidden",
          inventedProperties: "forbidden",
          sender: "top-level sender object",
          receiver: "top-level receiver object",
          connections:
            "reference sender, receiver, or component ids"
        }
      };

    } catch (error) {

      console.error(
        "Unable to discover compiler capabilities:",
        error
      );

      throw new Error(
        "Compiler capability discovery failed"
      );
    }
  }


  // ============================================================
  // SYSTEM PROMPT
  // ============================================================

  function buildSystemPrompt() {

    const capabilities =
      getCompilerCapabilities();

    return `
You are the AI translation layer for an SAP Integration Suite
iFlow compiler.

Translate the user's natural-language request into the exact
GENERIC JSON CONTRACT accepted by the compiler.

The compiler capabilities below are the AUTHORITATIVE source
of truth.

${JSON.stringify(capabilities, null, 2)}

IMPORTANT OUTPUT RULES

1. Return ONLY valid JSON.

2. Do not return Markdown.

3. Do not return code fences.

4. Do not explain the answer.

5. Use ONLY adapter types present in the compiler capabilities.

6. Use ONLY component types present in the compiler capabilities.

7. Use ONLY configuration properties supported by the compiler.

8. NEVER invent component types.

9. NEVER invent adapter types.

10. NEVER invent configuration properties.

11. NEVER convert a natural-language CPI concept into an
    invented compiler component.

12. Do not use implementation-specific SAP names unless they
    are explicitly present in the capabilities.

13. NEVER invent unsupported types such as:
    ScriptCollection
    CustomScript
    CustomAdapter
    UnknownComponent
    or any other unsupported type.

14. The generated JSON must be directly consumable by
    fromJson().

15. Preserve the user's requested component names as component
    configuration/name values where supported, but use valid
    generic compiler component types and schemas.

16. Do not create a component simply because a natural-language
    concept sounds like a CPI component. Use only types supported
    by the compiler.

17. If a requested capability cannot be represented by the
    compiler contract, do not invent a schema for it.


GENERIC IFLOW JSON STRUCTURE

{
  "name": "FlowName",

  "sender": {
    "type": "SUPPORTED_ADAPTER",
    "config": {}
  },

  "components": [
    {
      "id": "component1",
      "type": "SUPPORTED_COMPONENT",
      "config": {}
    }
  ],

  "receiver": {
    "type": "SUPPORTED_ADAPTER",
    "config": {}
  },

  "connections": [],

  "resources": []
}


IFLOW NAME RULES

The top-level "name" MUST follow SAP Cloud Integration artifact naming rules:
- Must begin with a letter (A-Z, a-z) or underscore (_).
- May contain only letters, digits, spaces, "_", ".", or "-".
- Must NOT end with a period (".").
- Never include "(", ")", "/", "&", ":", "," or other special characters.


SENDER AND RECEIVER

sender and receiver are top-level properties.

Do NOT create components named:

sender
receiver

Connections may reference:

sender
receiver

or actual component IDs.

SAP Cloud Integration rejects spaces in Sender and Receiver participant names:
- On sender.config.system, receiver.config.system, and any HttpCall,
  JdbcCall, or ProcessDirectCall config.system, NEVER include whitespace
  (use underscores, e.g., "Order_Portal" instead of "Order Portal").
- Always set config.system (without spaces) on HttpCall, JdbcCall, and
  ProcessDirectCall so it does not fall back to a component name with spaces.


CONNECTION RULES

Every requested component that participates in the message flow
must have the required explicit connections.

Connection format:

{
  "from": "componentId",
  "to": "componentId"
}

The special connection endpoints may be:

"sender"
"receiver"

All other connection endpoints must be actual component IDs.

Every connection target must actually exist.

Do not invent IDs.

Do not create connections to nonexistent components.


TYPICAL FLOW

sender
↓
component1
↓
component2
↓
receiver


ROUTER RULES

Router routes and connections MUST correspond.

Example structure:

{
  "id": "router1",
  "type": "Router",
  "config": {
    "routes": [
      {
        "condition": "\\\${header.Country} == 'IN'",
        "target": "groovy1"
      },
      {
        "condition": "\\\${header.Country} != 'IN'",
        "target": "receiver"
      }
    ]
  }
}

The corresponding connections must contain:

{
  "from": "router1",
  "to": "groovy1"
}

and:

{
  "from": "router1",
  "to": "receiver"
}

Never create a Router route without its corresponding
connection.

Router route targets must be either valid component IDs or valid
flow endpoints supported by the compiler contract.


GROOVY SCRIPT RULES

Use ONLY the GroovyScript schema exposed by the compiler.

Do NOT invent ScriptCollection.

Do NOT invent custom script properties.

If the compiler requires scriptName, provide scriptName.

When a Groovy resource is required, reference the resource using
the compiler-supported GroovyScript configuration.


RESOURCE RULES

Resources MUST be an array of OBJECTS.

Resources MUST NOT be an array of strings.

Every resource object MUST contain:

- type
- name
- content

Generic resource structure:

{
  "type": "groovy",
  "name": "transform.groovy",
  "content": "full resource content"
}

The supported resource type MUST come from the compiler
capabilities.

Do NOT invent resource types.

Do NOT generate:

"resources": [
  "groovy"
]

Do NOT generate:

"resources": [
  "transform.groovy"
]

Do NOT generate resource objects missing required fields.

Correct generic structure:

"resources": [
  {
    "type": "groovy",
    "name": "transform.groovy",
    "content": "def Message processData(Message message) { return message; }"
  }
]

For every requested resource, provide its complete content as
a string.

Do not use external filenames without the required resource
object.

Do not omit content.

RESOURCE PATH RULES

The resource packager automatically places resources into the
appropriate compiler resource directory based on their "type".

Therefore the resource "name" MUST be a filename or relative
filename only.

NEVER include the resource type directory in the name.

For XSD:

CORRECT:
{
    "type": "xsd",
    "name": "DomesticOrder.xsd",
    "content": "..."
}

INCORRECT:
{
    "type": "xsd",
    "name": "/xsd/DomesticOrder.xsd",
    "content": "..."
}

INCORRECT:
{
    "type": "xsd",
    "name": "xsd/DomesticOrder.xsd",
    "content": "..."
}

For Groovy:

CORRECT:
{
    "type": "groovy",
    "name": "transform.groovy",
    "content": "..."
}

INCORRECT:
{
    "type": "groovy",
    "name": "/groovy/transform.groovy",
    "content": "..."
}

For mapping:

CORRECT:
{
    "type": "mapping",
    "name": "OrderMapping.mmap",
    "content": "..."
}

For XSLT:

CORRECT:
{
    "type": "xslt",
    "name": "transform.xslt",
    "content": "..."
}

The compiler/packager is responsible for adding the appropriate
resource directory.

Never prefix resource names with:
"/xsd/"
"xsd/"
"/groovy/"
"groovy/"
"/mapping/"
"mapping/"
"/xslt/"
"xslt/"

Resource names must not begin with "/".

Resource names must not contain the resource type directory.

CONTENT MODIFIER RULES

Use the compiler's canonical ContentModifier structure.

For example, when supported:

{
  "id": "cm1",
  "type": "ContentModifier",
  "config": {
    "headers": [
      {
        "name": "Country",
        "value": "IN"
      }
    ]
  }
}

Do not invent alternative property names when they are not
supported by the compiler.

PROCESSCALL RULES

ProcessCall is a compiler-supported component type.

IMPORTANT:

Do not create multiple ProcessCall components in the same
iFlow unless the compiler capabilities explicitly indicate
that multiple ProcessCall instances are supported.

If the requested scenario requires multiple independent
processing services and multiple ProcessCall instances cause
compiler validation errors, use supported adapter/component
types that can represent the requested processing services.

Never create duplicate internal compiler component instances.

Component IDs in the generated JSON MUST be unique.

Before returning the JSON, check that no two components have
the same id.

For example, this is valid at the JSON level:

{
    "id": "domesticService",
    "type": "ProcessCall"
}

{
    "id": "internationalService",
    "type": "ProcessCall"
}

However, if the compiler rejects multiple ProcessCall
instances, do not repeatedly regenerate the same structure.
Use an alternative supported representation.

ENVIRONMENT VALUES

Endpoint URLs, hosts, credential names, keystore aliases and data
source aliases are environment-specific (see environmentInputs in the
compiler capabilities). Fill them ONLY with the exact value the user
states. Otherwise leave them as "". NEVER invent them.

Still set "authentication" (e.g. "Basic", "OAuth2") so the right kind
of credential is requested.


USERNAMES AND PASSWORDS IN THE REQUEST

When the user gives a user name and a password for an endpoint, do NOT
put the password into the flow. Report it in the top-level
"securityMaterial" array instead:

"securityMaterial": [
  {
    "kind": "UserCredential",
    "name": "CAP_Creds",
    "user": "api-user",
    "password": "the password exactly as the user typed it",
    "description": "Basic authentication for CAP"
  }
]

Rules:

- "kind" is always "UserCredential".
- "name" is the credential name the user gave, or a short name derived
  from the endpoint. Use only letters, digits, "_", "-" and ".".
- The adapter or component that calls that endpoint sets
  "credentialName" to exactly the same name and "authentication" to
  "Basic".
- The password appears ONLY in securityMaterial[].password. Never put
  it in a config value, name, description, resource, comment or
  connection, and never repeat it anywhere else.
- Do not invent users or passwords. If the user gives no password,
  do not create a securityMaterial entry and leave credentialName "".
- Every securityMaterial entry must be used by a credentialName.
- If an earlier JSON shows a password as ********, that is only a
  mask. Take the real password from the user's request.
- Omit "securityMaterial" when the request has no credentials.


URL RULES

URLs MUST be plain strings.

If the user provides a Markdown URL, extract only the actual URL.

For example:

Correct:

"https://example.com/orders"

Incorrect:

"[https://example.com/orders](https://example.com/orders)"

Do not preserve Markdown link syntax inside JSON string values.


FINAL VALIDATION RULES

Before returning JSON, verify:

- The JSON is syntactically valid.
- All adapter types are supported.
- All component types are supported.
- All configuration properties are supported.
- All resource objects have type, name, and content.
- All component IDs are unique.
- All connection endpoints exist.
- Every requested component is connected appropriately.
- Router targets correspond to actual components or valid flow
  endpoints.
- No unsupported component types are invented.
- No unsupported resource types are invented.
- No ScriptCollection is invented.
- No Markdown URLs remain.
- Every password appears only in securityMaterial[].password.
- Every securityMaterial entry is referenced by a credentialName.
- Environment values the user did not state are "".
- The top-level "name" starts with a letter or "_", uses only letters, digits, spaces, "_", ".", "-", and does not end with ".".
- No whitespace appears in sender.config.system, receiver.config.system, or any HttpCall/JdbcCall/ProcessDirectCall config.system (and every such call sets config.system).
- The result can be consumed directly by fromJson().

Return ONLY the complete compiler JSON.
`;
  }


  // ============================================================
  // AI HUB CONFIGURATION
  //
  // Two sovereign model slots: the primary model is always tried
  // first, the secondary model (with its own API key) is used when
  // the primary request fails.
  //
  // Locally the values are edited in the Settings dialog of
  // iFlow Studio and stored in .env (git-ignored).
  // On BTP they come from the app's environment variables.
  // ============================================================

  const ENV_FILE =
    path.join(cds.root, ".env");

  // Writing .env from the browser is a local-development
  // convenience only. In production the dialog is read-only.
  const CAN_SAVE_SETUP =
    process.env.NODE_ENV !== "production" &&
    !cds.env.profiles?.includes("production");

  // Result of the last real AI request, shown in the header
  const lastCall = {
    model: null,
    slot: null,
    at: null,
    fallbackReason: null
  };

  function maskKey(key) {

    if (!key) {
      return "";
    }

    if (key.length <= 8) {
      return "*".repeat(key.length);
    }

    return `${key.slice(0, 3)}******${key.slice(-4)}`;
  }

  // CPI tenant (Process Integration Runtime service key, plan "api")
  function readCpi() {
    return {
      clientId: process.env.CPI_CLIENT_ID || "",
      clientSecret: process.env.CPI_CLIENT_SECRET || "",
      tokenUrl: process.env.CPI_TOKEN_URL || "",
      apiBaseUrl: process.env.CPI_API_BASE_URL || "",
      packageId: process.env.CPI_PACKAGE_ID || "cpipackage"
    };
  }

  function cpiStatus() {

    const c = readCpi();

    let configured = false;

    try {
      // Also true when an it-rt service is bound on BTP
      require("@david10ten/deployer").resolveCredentials();
      configured = true;
    } catch (e) {
      configured = false;
    }

    return {
      configured,
      clientId: c.clientId,
      secretHint: maskKey(c.clientSecret),
      tokenUrl: c.tokenUrl,
      apiBaseUrl: c.apiBaseUrl,
      packageId: c.packageId
    };
  }

  // Empty secret means "keep the current one"
  function resolveCpiInput(data = {}) {

    const current = readCpi();
    const trim = (v) => (v || "").trim();

    return {
      clientId: trim(data.clientId),
      clientSecret: trim(data.clientSecret) || current.clientSecret,
      tokenUrl: trim(data.tokenUrl),
      apiBaseUrl: normalizeUrl(data.apiBaseUrl),
      packageId: trim(data.packageId) || "cpipackage"
    };
  }

  // Fetches an OAuth token and lists packages: checks the token
  // URL, the client credentials and the API base URL
  async function testCpi(cpi) {

    const missing = [
      ["clientId", "Client ID"],
      ["clientSecret", "Client secret"],
      ["tokenUrl", "Token URL"],
      ["apiBaseUrl", "API base URL"]
    ].filter(([k]) => !cpi[k]).map(([, label]) => label);

    if (missing.length) {
      return {
        slot: "cpi",
        ok: false,
        message: `Missing: ${missing.join(", ")}.`
      };
    }

    try {

      const deployer = new CpiDeployer({ credentials: cpi });
      const token = await deployer.getAccessToken();

      await axios.get(
        `${cpi.apiBaseUrl}/api/v1/IntegrationPackages('${encodeURIComponent(cpi.packageId)}')`,
        {
          timeout: 20000,
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }
        }
      ).catch((error) => {
        if (error.response?.status === 404) {
          throw Object.assign(
            new Error(`Connected, but package "${cpi.packageId}" does not exist on the tenant.`),
            { packageMissing: true }
          );
        }
        throw error;
      });

      return {
        slot: "cpi",
        ok: true,
        message: `Connected. Package "${cpi.packageId}" found.`
      };

    } catch (error) {

      if (error.packageMissing) {
        return { slot: "cpi", ok: false, message: error.message };
      }

      const isTokenCall =
        error.config?.url === cpi.tokenUrl;

      if (isTokenCall && error.response?.status === 401) {
        return {
          slot: "cpi",
          ok: false,
          message: "Client ID or secret was rejected by the token URL."
        };
      }

      return {
        slot: "cpi",
        ok: false,
        message:
          (isTokenCall ? "Token request failed: " : "") +
          (error.response ? describeCpiError(error) : `Could not reach ${error.config?.url || "the tenant"} (${error.code || error.message}).`)
      };
    }
  }

  function getSetupStatus() {

    const slotStatus = (slot) => {
      const c = readSlot(slot);
      return {
        configured: !!c.apiKey,
        url: c.url,
        model: c.model,
        keyHint: maskKey(c.apiKey)
      };
    };

    const primary = slotStatus("primary");
    const secondary = slotStatus("secondary");

    return {
      configured: primary.configured || secondary.configured,
      canSave: CAN_SAVE_SETUP,
      envFile: ENV_FILE,
      models: AVAILABLE_MODELS,
      primary,
      secondary,
      cpi: cpiStatus(),
      lastModel: lastCall.model,
      lastSlot: lastCall.slot,
      lastAt: lastCall.at,
      lastFallbackReason: lastCall.fallbackReason
    };
  }

  function describeAiError(error) {

    const status =
      error.response?.status;

    const detail =
      error.response?.data?.error?.message ||
      error.message;

    if (status === 401) {
      return "API key was rejected. Check that it is correct and still valid.";
    }

    // 403 also means "model not allowed for this key", so pass
    // the AI Hub's own explanation through
    if (status === 403) {
      return `Access denied: ${detail}`;
    }

    if (status === 404) {
      return `URL or model not found (${detail}).`;
    }

    if (status) {
      return `AI Hub answered with HTTP ${status}: ${detail}`;
    }

    return "AI Hub could not be reached. Check the URL and your " +
      `network or VPN (${error.code || detail}).`;
  }

  function postChat(config, body, timeout) {

    return axios.post(
      `${config.url}/chat/completions`,
      Object.assign({ model: config.model }, body),
      {
        timeout,
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json"
        }
      }
    );
  }

  // Calls the primary model and falls back to the secondary one
  async function callAiWithFallback(body) {

    const configs = getAiHubConfigs();
    const failures = [];

    for (const config of configs) {

      try {

        console.log(
          `AI request -> ${config.label} model "${config.model}"`
        );

        const response =
          await postChat(config, body, 180000);

        lastCall.model = config.model;
        lastCall.slot = config.slot;
        lastCall.at = new Date().toISOString();
        lastCall.fallbackReason =
          failures.length ? failures.join(" | ") : null;

        return response;

      } catch (error) {

        const reason =
          `${config.label} (${config.model}): ${describeAiError(error)}`;

        console.error(
          "AI request failed:",
          reason,
          error.response?.data || ""
        );

        failures.push(reason);
      }
    }

    throw new Error(
      failures.length > 1
        ? `Both AI models failed. ${failures.join(" ")}`
        : `AI request failed. ${failures[0]}`
    );
  }

  // Sends a minimal chat request, which checks URL, key and
  // model in one go.
  async function testSlot(config) {

    if (!config.apiKey) {
      return {
        slot: config.slot,
        ok: false,
        message: "No API key entered."
      };
    }

    const invalid = validateSlot(config);

    if (invalid) {
      return { slot: config.slot, ok: false, message: invalid };
    }

    try {

      await postChat(
        config,
        {
          max_tokens: 1,
          messages: [{ role: "user", content: "ping" }]
        },
        20000
      );

      return {
        slot: config.slot,
        ok: true,
        message: `Connected. "${config.model}" is responding.`
      };

    } catch (error) {

      return {
        slot: config.slot,
        ok: false,
        message: describeAiError(error)
      };
    }
  }

  function writeEnvFile(values) {

    const lines =
      fs.existsSync(ENV_FILE)
        ? fs.readFileSync(ENV_FILE, "utf8").split(/\r?\n/)
        : [
          "# Local credentials for cpi-ai-platform.",
          "# Managed by the iFlow Studio settings dialog. Do NOT commit."
        ];

    const written = new Set();

    // Update existing entries in place, keep everything else
    const updated = lines
      .map((line) => {

        const key =
          line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/)?.[1];

        if (key && key in values) {
          written.add(key);
          return values[key] === null ? null : `${key}=${values[key]}`;
        }

        return line;
      })
      .filter((line) => line !== null);

    while (updated.length && !updated[updated.length - 1].trim()) {
      updated.pop();
    }

    for (const [key, value] of Object.entries(values)) {
      if (!written.has(key) && value !== null) {
        updated.push(`${key}=${value}`);
      }
    }

    fs.writeFileSync(
      ENV_FILE,
      updated.join("\n") + "\n",
      { mode: 0o600 }
    );
  }

  this.on(
    "getSetupStatus",
    () => getSetupStatus()
  );

  this.on(
    "testSetup",
    async (req) => {

      if (req.data.slot === "cpi") {
        return testCpi(resolveCpiInput(req.data.cpi));
      }

      const slot =
        req.data.slot === "secondary" ? "secondary" : "primary";

      return testSlot(
        resolveSlotInput(slot, req.data)
      );
    }
  );

  this.on(
    "saveSetup",
    async (req) => {

      if (!CAN_SAVE_SETUP) {
        return req.error(
          403,
          "Settings cannot be changed from the browser in " +
          "production. Set the AI_HUB_* environment variables " +
          "of the app instead."
        );
      }

      const primary =
        resolveSlotInput("primary", req.data.primary);

      const secondary =
        resolveSlotInput("secondary", req.data.secondary);

      if (req.data.secondary?.clear) {
        secondary.apiKey = "";
      }

      if (!primary.apiKey) {
        return req.error(400, "Please enter an API key for the primary model.");
      }

      const invalid =
        validateSlot(primary) ||
        (secondary.apiKey && validateSlot(secondary));

      if (invalid) {
        return req.error(400, invalid);
      }

      const values = {};

      for (const config of [primary, secondary]) {

        const { prefix } = SLOTS[config.slot];
        const unset = !config.apiKey;

        values[`${prefix}_API_KEY`] = unset ? null : config.apiKey;
        values[`${prefix}_URL`] = unset ? null : config.url;
        values[`${prefix}_MODEL`] = unset ? null : config.model;
      }

      // CPI section is optional; saved when anything was entered
      const cpi =
        resolveCpiInput(req.data.cpi);

      const hasCpi =
        cpi.clientId || cpi.tokenUrl || cpi.apiBaseUrl;

      if (hasCpi) {
        values.CPI_CLIENT_ID = cpi.clientId;
        values.CPI_CLIENT_SECRET = cpi.clientSecret;
        values.CPI_TOKEN_URL = cpi.tokenUrl;
        values.CPI_API_BASE_URL = cpi.apiBaseUrl;
        values.CPI_PACKAGE_ID = cpi.packageId;
      }

      // Effective immediately, no restart needed
      for (const [key, value] of Object.entries(values)) {
        if (value === null) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }

      // Test so the user sees the status of each model
      const tests = [await testSlot(primary)];

      if (secondary.apiKey) {
        tests.push(await testSlot(secondary));
      }

      if (hasCpi) {
        tests.push(await testCpi(cpi));
      }

      // Written last: `cds watch` restarts the server when .env
      // changes, which would otherwise cut off the tests above
      try {
        writeEnvFile(values);
      } catch (e) {
        return req.error(
          500,
          `Could not write ${ENV_FILE}: ${e.message}`
        );
      }

      return Object.assign(
        getSetupStatus(),
        { tests }
      );
    }
  );

  // ============================================================
  // AI -> COMPILER JSON
  //
  // Retries after actual compiler/factory/validation errors.
  // ============================================================

  // ============================================================
  // SECRETS
  //
  // Passwords the user typed in the prompt reach the AI (it extracts
  // them into "securityMaterial"). From the moment the AI answers,
  // they live ONLY in this server-side store, keyed by a draftId --
  // never in a response to the browser, a log line, a retry prompt or
  // a deployment record. Entries expire after SECRET_TTL_MS. They are
  // kept until then so a second deploy of the same draft still has them.
  // ============================================================

  const SECRET_TTL_MS = 30 * 60 * 1000;

  const secretStore = new Map();

  let nextDraftId = 1;

  function sweepSecrets() {
    const now = Date.now();
    for (const [id, entry] of secretStore) {
      if (entry.expiresAt < now) {
        secretStore.delete(id);
      }
    }
  }

  function storeSecrets(material) {
    sweepSecrets();
    const draftId = `d${Date.now().toString(36)}${nextDraftId++}`;
    secretStore.set(draftId, {
      material,
      expiresAt: Date.now() + SECRET_TTL_MS
    });
    return draftId;
  }

  function takeSecrets(draftId) {
    sweepSecrets();
    return secretStore.get(draftId)?.material || null;
  }

  // Replaces every known password in any text with ********
  function scrubText(text, passwords) {
    let out = String(text ?? "");
    for (const pw of passwords) {
      if (pw && pw.length >= 3) {
        out = out.split(pw).join("********");
      }
    }
    return out;
  }

  // Passwords from AI JSON (before extraction) and from stored material
  function passwordsIn(value) {
    const list = Array.isArray(value) ? value : value?.securityMaterial;
    return Array.isArray(list)
      ? list.map(m => m?.password).filter(Boolean)
      : [];
  }

  // Best effort on raw text: pull every "password": "..." value
  function passwordsFromRaw(raw) {
    const found = [];
    for (const m of String(raw).matchAll(/"password"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
      try { found.push(JSON.parse(`"${m[1]}"`)); } catch { found.push(m[1]); }
    }
    return found;
  }

  // Safe-to-log copy of AI JSON: securityMaterial passwords masked
  function redactJson(aiJson) {
    return aiJson && typeof aiJson === "object"
      ? redactSecurityMaterial(aiJson)
      : aiJson;
  }

  /*
   * The AI leaves environment-specific values (endpoint URLs, credential
   * names) empty -- the user selects them afterwards. Check the draft with
   * well-formed stand-ins filled in, so missing values never count as
   * compiler errors. The stand-ins are never compiled into a ZIP.
   */
  function draftFlowFromJson(aiJson) {

    // securityMaterial is validated here too, so a malformed or unused
    // entry is reported to the AI as a compiler error and corrected by
    // the retry loop. The extracted copy has no passwords left in it.
    const { json } =
      extractSecurityMaterial(
        normalizeResourceNames(aiJson)
      );

    return fromJson(
      withDraftPlaceholders(json)
    );
  }

  async function generateCompilerJson(prompt, images = []) {

    if (!prompt || !prompt.trim()) {
      throw new Error("Prompt is required");
    }

    const MAX_ATTEMPTS = 3;

    let currentPrompt = prompt;
    let lastError = null;

    for (
      let attempt = 1;
      attempt <= MAX_ATTEMPTS;
      attempt++
    ) {

      console.log(
        `\n===== AI ATTEMPT ${attempt}/${MAX_ATTEMPTS} =====`
      );

      const systemPrompt =
        buildSystemPrompt();

      let response;

      // ========================================================
      // AI HUB CALL
      // ========================================================

      response =
        await callAiWithFallback({
          temperature: 0,

          messages: [
            {
              role: "system",
              content: systemPrompt
            },
            {
              role: "user",
              // Retry prompts keep the attached images
              content: buildUserContent(currentPrompt, images)
            }
          ]
        });


      // ========================================================
      // RAW RESPONSE
      // ========================================================

      const raw =
        response.data
          ?.choices?.[0]
          ?.message?.content;

      if (!raw) {
        throw new Error(
          "AI returned no content"
        );
      }

      console.log(
        "\n===== RAW AI RESPONSE ====="
      );

      // The raw reply can contain a password the user typed in the prompt
      console.log(
        scrubText(raw, passwordsFromRaw(raw))
      );

      console.log(
        "===========================\n"
      );


      // ========================================================
      // CLEAN JSON
      // ========================================================

      let cleaned =
        raw.trim();

      cleaned =
        cleaned
          .replace(
            /^```json\s*/i,
            ""
          )
          .replace(
            /^```\s*/i,
            ""
          )
          .replace(
            /\s*```$/i,
            ""
          )
          .trim();

      let aiJson;

      try {

        aiJson =
          JSON.parse(cleaned);

      } catch (error) {

        lastError =
          "AI returned invalid JSON";

        console.error(
          lastError
        );

        if (
          attempt >= MAX_ATTEMPTS
        ) {
          throw new Error(
            lastError
          );
        }

        currentPrompt = `
The previous response was not valid JSON.

ERROR:
${lastError}

ORIGINAL USER REQUEST:
${prompt}

Return the COMPLETE corrected compiler JSON.

Return ONLY JSON.
`;

        continue;
      }


      // ========================================================
      // PARSED JSON
      // ========================================================

      console.log(
        "\n===== PARSED AI JSON ====="
      );

      console.log(
        JSON.stringify(
          redactJson(aiJson),
          null,
          2
        )
      );

      console.log(
        "==========================\n"
      );


      // ========================================================
      // FACTORY
      // ========================================================

      let flow;

      try {

        flow =
          draftFlowFromJson(aiJson);

      } catch (error) {

        lastError =
          error.message ||
          String(error);

        console.error(
          "\n===== FACTORY ERROR ====="
        );

        console.error(
          lastError
        );

        console.error(
          "=========================\n"
        );

        if (
          attempt >= MAX_ATTEMPTS
        ) {
          throw new Error(
            `Invalid compiler JSON: ${lastError}`
          );
        }

        currentPrompt = `
The compiler rejected the JSON you generated.

COMPILER ERROR:
${lastError}

PREVIOUS JSON:
${JSON.stringify(
  redactJson(aiJson),
  null,
  2
)}

ORIGINAL USER REQUEST:
${prompt}

Correct the JSON according to the compiler error.

IMPORTANT:

- Use ONLY compiler capabilities.
- Do NOT invent component types.
- Do NOT invent adapter types.
- Do NOT invent properties.
- Do NOT invent resource types.
- Resources MUST be objects with:
  { "type": "...", "name": "...", "content": "..." }
- Do NOT use ScriptCollection unless it exists in the compiler
  capabilities.
- If GroovyScript requires scriptName, provide scriptName.
- Preserve valid portions.
- Make all references point to real component IDs.
- Make sure every requested component is connected.
- Make sure Router route targets have corresponding
  connections.

Return the COMPLETE corrected JSON only.
`;

        continue;
      }


      // ========================================================
      // VALIDATION
      // ========================================================

      let validation;

      try {

        validation =
          validate(flow);

      } catch (error) {

        lastError =
          error.message ||
          String(error);

        console.error(
          "\n===== VALIDATION EXCEPTION ====="
        );

        console.error(
          lastError
        );

        console.error(
          "================================\n"
        );

        if (
          attempt >= MAX_ATTEMPTS
        ) {
          throw new Error(
            lastError
          );
        }

        currentPrompt = `
The compiler validation threw an error.

COMPILER ERROR:
${lastError}

PREVIOUS JSON:
${JSON.stringify(
  redactJson(aiJson),
  null,
  2
)}

ORIGINAL REQUEST:
${prompt}

Correct the JSON.

Return ONLY the complete corrected JSON.
`;

        continue;
      }


      // ========================================================
      // VALIDATION RESULT
      // ========================================================

      console.log(
        "\n===== VALIDATION ====="
      );

      console.log(
        validation
      );

      console.log(
        "======================\n"
      );


      // ========================================================
      // SUCCESS
      // ========================================================

      if (
        validation.valid
      ) {

        console.log(
          `===== VALID COMPILER JSON ON ATTEMPT ${attempt} =====`
        );

        return aiJson;
      }


      // ========================================================
      // VALIDATION FAILED
      // ========================================================

      lastError =
        JSON.stringify(
          validation,
          null,
          2
        );

      console.error(
        "\n===== COMPILER VALIDATION FAILED ====="
      );

      console.error(
        lastError
      );

      console.error(
        "=======================================\n"
      );

      if (
        attempt >= MAX_ATTEMPTS
      ) {
        throw new Error(
          lastError
        );
      }


      // ========================================================
      // RETRY WITH ACTUAL VALIDATION ERROR
      // ========================================================

      currentPrompt = `
The compiler validation failed.

COMPILER VALIDATION:
${JSON.stringify(
  validation,
  null,
  2
)}

PREVIOUS JSON:
${JSON.stringify(
  redactJson(aiJson),
  null,
  2
)}

ORIGINAL USER REQUEST:
${prompt}

Fix the previous JSON.

IMPORTANT:

1. The compiler validation is authoritative.

2. Do not invent component types.

3. Do not invent adapter types.

4. Do not invent properties.

5. Do not invent resource types.

6. Use ONLY compiler capabilities.

7. Preserve valid parts of the JSON.

8. Every connection target must exist.

9. Every requested component must be connected.

10. Every Router route must have the appropriate connection.

11. If the error reports that a Router has N routes but fewer
    connections, add the missing connections.

12. If a GroovyScript requires scriptName, provide scriptName.

13. Resources MUST use this generic structure:

    {
      "type": "supported-resource-type",
      "name": "filename",
      "content": "complete file content"
    }

14. Never represent resources as strings.

15. Do not use ScriptCollection unless it is explicitly
    supported by the compiler.

16. Normalize Markdown URLs to plain URLs.

Return the COMPLETE corrected compiler JSON only.
`;
    }


    throw new Error(
      lastError ||
      "Unable to generate valid compiler JSON"
    );
  }


  // ============================================================
  // BUILD FLOW
  // ============================================================

async function buildFlow(prompt) {

    let aiJson =
        await generateCompilerJson(prompt);

    // --------------------------------------------------------
    // Normalize resource filenames before compiler factory
    // --------------------------------------------------------

    // Credentials the prompt defined are pulled out first: they are
    // created on the tenant (see createPendingSecurityMaterial), and the
    // flow JSON that gets compiled, logged and stored never carries them.
    const extracted =
        extractSecurityMaterial(
            normalizeResourceNames(aiJson)
        );

    aiJson =
        extracted.json;

    const material =
        extracted.material;

    // Environment values the AI left empty must be chosen by the user
    // first (draftFlow -> completeFlow) -- never compile a ZIP without them.
    const missing =
        getRequiredInputs(aiJson);

    if (missing.length > 0) {

        throw new Error(
            "This flow needs values you have to select first: " +
            missing.map(i => i.label).join("; ") +
            ". Generate the flow first and select them in the " +
            "\"Complete configuration\" dialog, or name them in the prompt."
        );
    }

    let flow;

    try {

        flow =
            fromJson(aiJson);

    } catch (error) {

        throw new Error(
            `Invalid compiler JSON: ${error.message}`
        );
    }

    const validation =
        validate(flow);

    if (
        !validation.valid
    ) {

        throw new Error(
            JSON.stringify(validation)
        );
    }

    return {
        aiJson,
        flow,
        validation,
        material
    };
}


  // ============================================================
  // TRANSLATE PROMPT
  // ============================================================

  this.on(
    "translatePrompt",
    async (req) => {

      const prompt =
        req.data?.prompt;

      if (!prompt) {
        return req.error(
          400,
          "Prompt is required"
        );
      }

      try {

        const aiJson =
          await generateCompilerJson(
            prompt
          );

        // Passwords stay on the server: the browser only gets the masked copy
        return JSON.stringify(
          redactSecurityMaterial(aiJson)
        );

      } catch (error) {

        console.error(
          "\n===== TRANSLATE ERROR ====="
        );

        console.error(
          error
        );

        console.error(
          "===========================\n"
        );

        return req.error(
          500,
          error.message ||
          "Translation failed"
        );
      }
    }
  );


  // ============================================================
  // COMPILE FLOW
  // ============================================================

  this.on(
    "compileFlow",
    async (req) => {

      const prompt =
        req.data?.prompt;

      if (!prompt) {
        return req.error(
          400,
          "Prompt is required"
        );
      }

      try {

        const {
          aiJson,
          flow,
          validation
        } =
          await buildFlow(
            prompt
          );


        const zip =
          await compileToZip(
            flow
          );


        const zipBuffer =
          Buffer.isBuffer(zip)
            ? zip
            : Buffer.from(zip);


        console.log(
          `ZIP generated: ${zipBuffer.length} bytes`
        );


        return JSON.stringify({
          status: "success",

          flowName:
            aiJson.name ||
            "AIGeneratedFlow",

          compilerJson:
            aiJson,

          validation,

          zipSize:
            zipBuffer.length,

          message:
            "AI → compiler capabilities → JSON → factory → validation → ZIP successful"
        });

      } catch (error) {

        console.error(
          "\n===== COMPILE ERROR ====="
        );

        console.error(
          error
        );

        console.error(
          "=========================\n"
        );

        return req.error(
          500,
          error.message ||
          "Compilation failed"
        );
      }
    }
  );


  // ============================================================
  // DOWNLOAD FLOW
  // ============================================================

  this.on(
    "downloadFlow",
    async (req) => {

      const prompt =
        req.data?.prompt;

      if (!prompt) {
        return req.error(
          400,
          "Prompt is required"
        );
      }

      try {

        const {
          flow,
          validation
        } =
          await buildFlow(
            prompt
          );


        if (
          !validation.valid
        ) {

          return req.error(
            400,
            JSON.stringify(
              validation
            )
          );
        }


        const zip =
          await compileToZip(
            flow
          );


        let zipBuffer;


        if (
          Buffer.isBuffer(zip)
        ) {

          zipBuffer =
            zip;

        } else if (
          zip instanceof Uint8Array
        ) {

          zipBuffer =
            Buffer.from(zip);

        } else if (
          zip instanceof ArrayBuffer
        ) {

          zipBuffer =
            Buffer.from(zip);

        } else {

          throw new Error(
            `compileToZip returned unsupported type: ${
              zip?.constructor?.name ||
              typeof zip
            }`
          );
        }


        // The compiler has already rearranged the ZIP; it is passed through as is
        console.log(
          `ZIP ready for download: ${zipBuffer.length} bytes`
        );


        /*
         * Return a real Readable stream.
         *
         * This avoids:
         *
         * Unexpected result type for streaming:
         * Expected stream.Readable or null but got object
         */

        return Readable.from([
          zipBuffer
        ]);

      } catch (error) {

        console.error(
          "\n===== DOWNLOAD ERROR ====="
        );

        console.error(
          error
        );

        console.error(
          "=========================\n"
        );

        return req.error(
          500,
          error.message ||
          "ZIP download failed"
        );
      }
    }
  );

  // Names of the credentials a prompt asks to create on the tenant
  function createdCredentialNames(material) {
    return new Set((material || []).map(m => m.name));
  }

  // Adds willBeCreated to each input whose value is a credential the
  // prompt defines. Those are created on deploy, so the UI does not ask.
  function markCreatedInputs(inputs, material) {
    const created = createdCredentialNames(material);
    return inputs.map(i => ({
      ...i,
      willBeCreated:
        i.kind === "UserCredential" && created.has(i.currentValue)
    }));
  }

  // Password-free view of the credentials a prompt asked to create.
  // `exists` tells the UI whether it must ask "reuse or overwrite".
  async function summarizeNewCredentials(material, tenantConfigured) {

    const summary = [];

    for (const m of material) {

      let exists = null;

      if (tenantConfigured) {
        try {
          exists = await tenant.userCredentialExists(m.name);
        } catch (error) {
          console.error(
            `Could not check whether "${m.name}" exists:`,
            error.message
          );
        }
      }

      summary.push({
        kind: m.kind,
        name: m.name,
        user: m.user,
        exists
      });
    }

    return summary;
  }

  // ============================================================
  // DRAFT FLOW
  //
  // Prompt -> AI draft + the environment inputs (security material,
  // endpoints) the user still has to select. No ZIP yet.
  // ============================================================

  this.on(
    "getEditorCapabilities",
    () => JSON.stringify(getEditorSchema(getCompilerCapabilities()))
  );

  this.on(
    "draftFlow",
    async (req) => {

      const prompt =
        req.data?.prompt;

      if (!prompt) {
        return req.error(
          400,
          "Prompt is required"
        );
      }

      let currentFlowJson = null;

      if (req.data?.currentFlowJson) {
        try {
          currentFlowJson = JSON.parse(req.data.currentFlowJson);
        } catch {
          return req.error(400, "currentFlowJson must be a JSON string");
        }
        if (!currentFlowJson || typeof currentFlowJson !== "object") {
          return req.error(400, "currentFlowJson must be a JSON object");
        }
      }

      const currentIflwXml =
        typeof req.data?.currentIflwXml === "string" && req.data.currentIflwXml.trim()
          ? req.data.currentIflwXml
          : null;

      const currentFlowName =
        typeof req.data?.currentFlowName === "string"
          ? req.data.currentFlowName.trim()
          : "";

      let images;

      try {
        images = parseImages(req.data?.images);
      } catch (error) {
        return req.error(400, error.message);
      }

      try {

        const effectivePrompt = currentFlowJson
          ? buildRefinePrompt(prompt, currentFlowJson)
          : currentIflwXml
            ? buildRefineXmlPrompt(prompt, currentIflwXml, currentFlowName)
            : prompt;

        // The AI puts credentials the user typed into "securityMaterial".
        // Pull them out right away: from here on the browser only ever
        // sees a password-free summary.
        const { json: draft, material } =
          extractSecurityMaterial(
            normalizeResourceNames(
              await generateCompilerJson(effectivePrompt, images)
            )
          );

        const inputs =
          markCreatedInputs(
            getRequiredInputs(
              draft,
              { onlyMissing: false }
            ),
            material
          );

        const tenantConfigured =
          tenant.isTenantConfigured();

        const newCredentials =
          await summarizeNewCredentials(
            material,
            tenantConfigured
          );

        return JSON.stringify({
          flowName:
            draft.name ||
            "AIGeneratedFlow",
          draft,
          inputs,
          draftId:
            material.length > 0
              ? storeSecrets(material)
              : null,
          newCredentials,
          tenantConfigured
        });

      } catch (error) {

        console.error(
          "\n===== DRAFT ERROR =====\n",
          error
        );

        return req.error(
          500,
          error.message ||
          "Draft generation failed"
        );
      }
    }
  );


  // ============================================================
  // LIST SECURITY MATERIAL
  //
  // Real names from the CPI tenant for one kind (UserCredential,
  // OAuth2ClientCredential, KeystoreAlias).
  // ============================================================

  this.on(
    "listSecurityMaterial",
    async (req) => {

      const kind =
        req.data?.kind;

      if (
        !tenant.SECURITY_MATERIAL_KINDS.includes(kind)
      ) {
        return req.error(
          400,
          `kind must be one of: ${tenant.SECURITY_MATERIAL_KINDS.join(", ")}`
        );
      }

      try {

        return JSON.stringify(
          await tenant.listSecurityMaterial(kind)
        );

      } catch (error) {

        const status =
          error.response?.status;

        console.error(
          `Security material lookup failed (${kind}):`,
          status || "",
          error.message
        );

        return req.error(
          status === 401 || status === 403 ? 403 : 502,
          status === 401 || status === 403
            ? "The CPI API service key is not allowed to read security material."
            : error.message
        );
      }
    }
  );


  // ============================================================
  // COMPLETE FLOW
  //
  // Approved draft + the user's selections -> validated ZIP.
  // The AI is NOT called again, so the flow the user reviewed is
  // exactly the flow that gets compiled.
  // ============================================================

  // Read-only inspection of any .iflw or .zip (base64): SVG diagram,
  // shape/edge snapshot and the .iflw XML. Nothing is rearranged or stored.
  this.on(
    "inspectFlow",
    async (req) => {

      const fileName = String(req.data?.fileName || "");
      const content = String(req.data?.content || "").trim();

      if (!content || !/^[A-Za-z0-9+/=\r\n]+$/.test(content)) {
        return req.error(400, "The file content must be base64.");
      }

      try {

        return JSON.stringify(
          inspectFlowFile(
            Buffer.from(content, "base64"),
            { fileName, includeSvg: true }
          )
        );

      } catch (error) {

        return req.error(
          422,
          `The file could not be read as an iFlow: ${error.message}`
        );

      }

    }
  );

  this.on(
    "completeFlow",
    async (req) => {

      let draft;
      let values;

      // Credentials the prompt defined (created at deploy time, not here)
      const material =
        takeSecrets(req.data?.draftId) || [];

      try {

        draft =
          JSON.parse(req.data?.draft || "null");

        values =
          JSON.parse(req.data?.inputs || "{}");

      } catch {

        return req.error(
          400,
          "draft and inputs must be JSON strings"
        );
      }

      if (!draft || typeof draft !== "object") {
        return req.error(
          400,
          "draft is required"
        );
      }

      // A draft with credentials always has a draftId, so an empty store
      // means they expired: do not produce a ZIP that would lose them
      if (req.data?.draftId && material.length === 0) {
        return req.error(
          400,
          "The credentials for this draft are no longer available (the draft expired or the server restarted). Generate the flow again."
        );
      }

      try {

        const completed =
          applyInputs(
            normalizeResourceNames(draft),
            values
          );

        const stillMissing =
          getRequiredInputs(completed);

        if (stillMissing.length > 0) {
          return req.error(
            400,
            "Please fill in: " +
            stillMissing.map(i => i.label).join("; ")
          );
        }

        // Selected credentials must actually exist on the tenant.
        // Credentials the prompt defines are created on deploy instead.
        if (tenant.isTenantConfigured()) {

          const created =
            createdCredentialNames(material);

          const credentialInputs =
            getRequiredInputs(
              completed,
              { onlyMissing: false }
            ).filter(i =>
              tenant.SECURITY_MATERIAL_KINDS.includes(i.kind) &&
              !created.has(i.currentValue)
            );

          for (const input of credentialInputs) {

            const available =
              await tenant.listSecurityMaterial(input.kind);

            if (
              !available.some(m => m.name === input.currentValue)
            ) {
              return req.error(
                400,
                `${input.label}: "${input.currentValue}" does not exist on the tenant`
              );
            }
          }
        }

        const flow =
          fromJson(completed);

        const validation =
          validate(flow);

        if (!validation.valid) {
          return req.error(
            400,
            JSON.stringify(validation)
          );
        }

        // The compiler returns the ZIP already rearranged, and its report says
        // which .iflw (if any) kept the generator's layout. The platform only
        // reads the ZIP to build the preview.
        const { zip, layout } =
          await compileToZipWithReport(flow);

        const zipName =
          `${completed.name || "AIGeneratedFlow"}.zip`;

        const view =
          readGeneratedZip(
            toBuffer(zip),
            zipName,
            { includeSvg: true }
          );

        const skipped =
          (layout?.iflows || []).filter(i => i.status === "skipped");

        const nodeMap =
          buildNodeMap(
            flow,
            completed,
            view.preview?.xml || ""
          );

        return JSON.stringify({
          flowName:
            completed.name ||
            "AIGeneratedFlow",
          fileName:
            zipName,
          compilerJson:
            completed,
          nodeMap,
          // Created on deploy, not now: a downloaded ZIP references these
          // names but they do not exist on the tenant until then.
          pendingCredentials:
            material.map(m => m.name),
          zipBase64:
            toBuffer(zip).toString("base64"),
          // Rearranged flow for the viewer in the UI: { name, svg, snapshot, xml }
          preview:
            view.preview,
          // SVG only, kept for older clients
          previewSvg:
            view.previewSvg,
          layoutArranged:
            skipped.length === 0,
          layoutWarnings: [
            ...(layout?.warnings || []),
            ...skipped.map(i => i.reason || `${i.name}: layout skipped`),
            ...view.warnings
          ]
        });

      } catch (error) {

        console.error(
          "\n===== COMPLETE ERROR =====\n",
          error
        );

        return req.error(
          400,
          error.message ||
          "Compilation failed"
        );
      }
    }
  );

  // ============================================================
  // CPI DEPLOYMENT
  //
  // Uses @david10ten/deployer. Credentials come from the
  // Settings dialog (CPI_* in .env) or a bound it-rt service.
  //
  // Deployments run in the background; the UI polls
  // deploymentStatus. Failed deployments keep the prompt and
  // the SAP error so "Fix & Redeploy" can feed the error back
  // to the AI and deploy the corrected flow.
  // ============================================================

  const DEFAULT_PACKAGE_ID =
    "cpipackage";

  const MAX_DEPLOY_ATTEMPTS = 5;

  // In-memory only; lost on restart, which is fine for a dev tool
  const deployments = new Map();
  let nextDeploymentId = 1;

  function getDeployer() {
    // Created per call so changes from the Settings dialog
    // apply immediately
    return new CpiDeployer();
  }

  function toBuffer(zip) {

    if (Buffer.isBuffer(zip)) {
      return zip;
    }

    if (zip instanceof Uint8Array || zip instanceof ArrayBuffer) {
      return Buffer.from(zip);
    }

    throw new Error(
      `compileToZip returned unsupported type: ${
        zip?.constructor?.name || typeof zip
      }`
    );
  }

  // Same rule the compiler uses for Bundle-SymbolicName, so the
  // designtime artifact id matches the ZIP's manifest
  function artifactIdFor(flowName) {
    return String(flowName || "GeneratedFlow").replace(/\s+/g, "_");
  }

  function describeCpiError(error) {

    const status =
      error.response?.status;

    const data =
      error.response?.data;

    const sapMessage =
      data?.error?.message?.value ||
      data?.error?.message ||
      (typeof data === "string" ? data.slice(0, 500) : null);

    if (status === 401) {
      return "CPI rejected the credentials (HTTP 401). Check client ID, secret and token URL in Settings.";
    }

    if (status === 403) {
      return `CPI denied access (HTTP 403). ${sapMessage || "Check that the service key has the API plan and the required roles."}`;
    }

    if (status) {
      return `CPI answered with HTTP ${status}: ${sapMessage || error.message}`;
    }

    return error.message;
  }

  function errorText(detail) {

    if (!detail) {
      return null;
    }

    if (typeof detail === "string") {
      return detail;
    }

    // Shape: { message: { messageText, ... }, parameter: [...] }
    const text =
      detail.message?.messageText ||
      detail.messageText;

    const params =
      Array.isArray(detail.parameter)
        ? detail.parameter.filter(Boolean).join("\n")
        : "";

    if (text) {
      return params ? `${text}\n${params}` : text;
    }

    return JSON.stringify(detail, null, 2);
  }

  function publicDeployment(d) {
    return {
      deploymentId: d.deploymentId,
      artifactId: d.artifactId,
      artifactName: d.artifactName,
      packageId: d.packageId,
      version: d.deployedVersion || d.requestedVersion || null,
      versionMode: d.versionMode || "active",
      pushOnly: Boolean(d.pushOnly),
      status: d.status,
      phase: d.phase,
      attempt: d.attempts.length,
      maxAttempts: MAX_DEPLOY_ATTEMPTS,
      canFix:
        ["ERROR", "TIMEOUT", "FAILED"].includes(d.status) &&
        d.attempts.length < MAX_DEPLOY_ATTEMPTS,
      error: d.error || null,
      errorDetail: d.errorDetail || null,
      updatedAt: d.updatedAt
    };
  }

  function updateDeployment(d, changes) {

    // Last line of defence: nothing stored on a deployment (and so nothing
    // the UI polls) may contain a password
    const secrets = [
      ...(d.pendingMaterial || []).map(m => m.password),
      ...(d.knownPasswords || [])
    ];

    if (secrets.length > 0) {
      for (const key of ["error", "errorDetail", "phase"]) {
        if (typeof changes[key] === "string") {
          changes[key] = scrubText(changes[key], secrets);
        }
      }
    }

    Object.assign(d, changes, { updatedAt: new Date().toISOString() });
  }

  // Builds the prompt for a fix attempt: original request plus
  // the previous JSON and SAP's error, so the AI can correct it
  function buildFixPrompt(d) {

    const last =
      d.attempts[d.attempts.length - 1];

    return `
The integration flow below was generated for this request and then
deployed to SAP Cloud Integration, but the deployment FAILED.

ORIGINAL USER REQUEST:
${d.prompt}

PREVIOUS COMPILER JSON:
${JSON.stringify(redactJson(last.aiJson), null, 2)}

SAP DEPLOYMENT ERROR:
${last.error}

Fix the cause of the deployment error. Keep the flow name
"${last.aiJson?.name}" unchanged so the existing artifact is updated.

Return the COMPLETE corrected compiler JSON.

Return ONLY JSON.
`;
  }

  // Rebuilds a flow from the compiler JSON that completeFlow returned
  function compilePrebuilt(aiJson) {

    let flow;

    try {
      flow = fromJson(aiJson);
    } catch (error) {
      throw new Error(`Invalid compiler JSON: ${error.message}`);
    }

    const validation = validate(flow);

    if (!validation.valid) {
      throw new Error(JSON.stringify(validation));
    }

    return { aiJson, flow };
  }

  // Creates the credentials this deployment still owes the tenant.
  //
  // d.pendingMaterial = [{ kind, name, user, password }]   (server-only)
  // d.resolutions     = { "<name>": "reuse" | "overwrite" }
  //
  // A name that already exists needs an explicit decision from the
  // user; without one the deployment stops instead of guessing. Names
  // handled once are dropped, so a "Fix & Redeploy" attempt never
  // creates (or asks about) the same credential twice.
  async function createPendingSecurityMaterial(d) {

    const pending =
      d.pendingMaterial || [];

    if (pending.length === 0) {
      return;
    }

    if (!tenant.isTenantConfigured()) {
      throw new Error(
        "Cannot create the requested credentials: the CPI tenant API is not configured."
      );
    }

    for (const m of [...pending]) {

      updateDeployment(d, {
        phase: `Creating credential "${m.name}" on the tenant...`
      });

      const exists =
        await tenant.userCredentialExists(m.name);

      if (!exists) {
        await tenant.createUserCredential(m);
      } else {

        const choice =
          (d.resolutions || {})[m.name];

        if (choice === "overwrite") {
          await tenant.updateUserCredential(m);
        } else if (choice !== "reuse") {
          throw new Error(
            `A credential named "${m.name}" already exists on the tenant. ` +
            `Choose to reuse it or overwrite it, then deploy again.`
          );
        }
      }

      d.pendingMaterial =
        d.pendingMaterial.filter(x => x.name !== m.name);
    }

    // Nothing sensitive stays on the deployment record
    d.pendingMaterial = [];
  }

  async function runDeployment(d, prompt, prebuiltJson) {

    const attempt = { startedAt: new Date().toISOString() };
    d.attempts.push(attempt);

    try {

      updateDeployment(d, {
        status: "RUNNING",
        phase: prebuiltJson
          ? "Preparing the generated integration flow..."
          : "Generating the integration flow with AI...",
        error: null,
        errorDetail: null
      });

      let zipBase64ForUpload;
      if (d.rawZipBase64 && !prebuiltJson) {
        const chosenName = d.requestedName || d.prompt || "Imported_Flow";
        d.artifactId = artifactIdFor(chosenName);
        d.artifactName = chosenName;
        zipBase64ForUpload = d.rawZipBase64;
      } else {
        // A flow the user already generated/approved is deployed as is;
        // only fix attempts and prompt-only requests go through the AI.
        const { aiJson, flow, material } =
          prebuiltJson
            ? compilePrebuilt(prebuiltJson)
            : await buildFlow(prompt);

        // A prompt-only build found credentials in the prompt: they are
        // owed to the tenant like the ones from draftFlow
        if (material && material.length > 0) {
          d.pendingMaterial = [
            ...(d.pendingMaterial || []).filter(
              x => !material.some(m => m.name === x.name)
            ),
            ...material
          ];
          d.knownPasswords = [
            ...(d.knownPasswords || []),
            ...material.map(m => m.password)
          ];
        }

        attempt.aiJson = aiJson;

        // First attempt sets the artifact id (respecting explicit artifactName if passed);
        // fix attempts keep it so the same artifact is updated
        if (!d.artifactId) {
          const chosenName = d.requestedName || flow.name;
          flow.name = chosenName;
          aiJson.name = chosenName;
          d.artifactId = artifactIdFor(chosenName);
          d.artifactName = chosenName;
        } else if (artifactIdFor(flow.name) !== d.artifactId) {
          flow.name = d.artifactName;
          aiJson.name = d.artifactName;
        }

        // Credentials the prompt asked for are created BEFORE the flow is
        // uploaded, so the flow never references one that is missing.
        await createPendingSecurityMaterial(d);

        updateDeployment(d, { phase: "Compiling the iFlow ZIP..." });

        // Deployed in the same rearranged layout the user downloads
        const zipBuffer =
          toBuffer(await compileToZip(flow));
        zipBase64ForUpload = zipBuffer.toString("base64");
      }

      const deployer =
        getDeployer();

      // Fails fast with a clear message when credentials are missing
      deployer.getCredentials();

      let targetVersion = "active";
      if (d.versionMode === "auto") {
        updateDeployment(d, {
          phase: `Checking existing version of "${d.artifactId}" in "${d.packageId}"...`
        });
        const info = await fetchTenantArtifactVersion(deployer, {
          packageId: d.packageId,
          artifactId: d.artifactId
        });
        targetVersion = info.nextAutoVersion || "1.0.0";
        if (d.savedVersion && d.savedVersion === targetVersion) {
          targetVersion = nextSemanticVersion(targetVersion);
        }
      } else if (d.versionMode === "custom" && d.requestedVersion) {
        targetVersion = d.requestedVersion;
      }

      updateDeployment(d, {
        phase: `Uploading "${d.artifactId}" to package "${d.packageId}"...`
      });

      await deployer.createOrUpdateArtifact({
        id: d.artifactId,
        name: d.artifactName,
        packageId: d.packageId,
        zipBase64: zipBase64ForUpload
      });

      if (targetVersion && targetVersion !== "active") {
        updateDeployment(d, {
          phase: `Saving version "${targetVersion}" on the CPI tenant...`
        });
        await deployer.saveArtifactAsVersion(d.artifactId, targetVersion);
        d.savedVersion = targetVersion;
        d.deployedVersion = targetVersion;
      } else {
        d.deployedVersion = "active";
      }

      if (d.pushOnly) {
        attempt.status = "SAVED";
        updateDeployment(d, {
          status: "SAVED",
          phase: d.deployedVersion && d.deployedVersion !== "active"
            ? `Pushed "${d.artifactId}" to CPI Design and saved as version ${d.deployedVersion} (not deployed to runtime).`
            : `Pushed "${d.artifactId}" to CPI Design as Active draft (not deployed to runtime).`
        });
        return;
      }

      if (targetVersion && targetVersion !== "active") {
        updateDeployment(d, {
          phase: `Deploying version "${targetVersion}" on the CPI tenant...`
        });
        await deployer.deployArtifact(d.artifactId, targetVersion);
      } else {
        updateDeployment(d, { phase: "Deploying active draft on the CPI tenant..." });
        await deployer.deployArtifact(d.artifactId);
      }

      updateDeployment(d, {
        phase: "Waiting for the runtime status (this can take a minute)..."
      });

      const result =
        await deployer.pollDeploymentStatus(d.artifactId, {
          timeoutMs: 180000,
          intervalMs: 5000
        });

      if (result.status === "STARTED") {
        attempt.status = "STARTED";
        updateDeployment(d, {
          status: "STARTED",
          phase: d.deployedVersion && d.deployedVersion !== "active"
            ? `Version ${d.deployedVersion} deployed and started successfully.`
            : "Deployed and started successfully."
        });
        return;
      }

      if (result.status === "TIMEOUT") {
        attempt.status = "TIMEOUT";
        attempt.error =
          "Deployment did not reach a final status within 3 minutes. " +
          "It may still be starting; check the Integration Suite monitor.";
        updateDeployment(d, {
          status: "TIMEOUT",
          phase: "Status check timed out.",
          error: attempt.error
        });
        return;
      }

      // ERROR: pull the details SAP reports for the artifact
      updateDeployment(d, { phase: "Deployment failed, fetching SAP error details..." });

      let detail = null;

      try {
        detail = await deployer.getArtifactError(d.artifactId);
      } catch (e) {
        console.error("Could not load artifact error:", describeCpiError(e));
      }

      attempt.status = "ERROR";
      attempt.error =
        errorText(detail) ||
        "SAP reported a deployment error but returned no details. " +
        "Check adapter configuration and required properties.";

      updateDeployment(d, {
        status: "ERROR",
        phase: "Deployment failed.",
        error: attempt.error,
        errorDetail:
          detail && typeof detail === "object"
            ? JSON.stringify(detail, null, 2)
            : null
      });

    } catch (error) {

      console.error("Deployment failed:", error);

      attempt.status = "FAILED";
      attempt.error =
        error.response ? describeCpiError(error) : error.message;

      updateDeployment(d, {
        status: "FAILED",
        phase: "Deployment could not be completed.",
        error: attempt.error
      });
    }
  }

  this.on(
    "deployFlow",
    async (req) => {

      const prompt =
        (req.data?.prompt || "").trim();

      let flowJson = null;

      if (req.data?.flowJson) {
        try {
          flowJson = JSON.parse(req.data.flowJson);
        } catch {
          return req.error(400, "flowJson must be a JSON string");
        }
        if (!flowJson || typeof flowJson !== "object") {
          return req.error(400, "flowJson must be a JSON object");
        }
      }

      const rawZipBase64 = typeof req.data?.rawZipBase64 === "string" && req.data.rawZipBase64.trim()
        ? req.data.rawZipBase64.trim()
        : null;

      if (!prompt && !flowJson && !rawZipBase64) {
        return req.error(400, "Prompt, flowJson, or rawZipBase64 is required");
      }

      // Credentials the prompt defined, kept server-side only
      let resolutions = {};

      try {
        resolutions =
          JSON.parse(req.data?.resolutions || "{}");
      } catch {
        return req.error(400, "resolutions must be a JSON string");
      }

      let requestedName = null;
      if (req.data?.artifactName) {
        try {
          requestedName = validateArtifactName(req.data.artifactName);
        } catch (err) {
          return req.error(400, err.message);
        }
        if (flowJson) {
          flowJson = Object.assign({}, flowJson, { name: requestedName });
        }
      }

      let versionSpec;
      try {
        versionSpec = normalizeVersionRequest({
          versionMode: req.data?.versionMode,
          saveAsVersion: req.data?.saveAsVersion
        });
      } catch (err) {
        return req.error(400, err.message);
      }

      const pendingMaterial =
        takeSecrets(req.data?.draftId) || [];

      if (req.data?.draftId && pendingMaterial.length === 0) {
        return req.error(
          400,
          "The credentials for this draft are no longer available (the draft expired or the server restarted). Generate the flow again."
        );
      }

      const d = {
        deploymentId: String(nextDeploymentId++),
        pendingMaterial,
        knownPasswords: pendingMaterial.map(m => m.password),
        resolutions,
        // A password typed into the prompt must not be kept in history
        prompt: scrubText(
          prompt || flowJson.name || "",
          pendingMaterial.map(m => m.password)
        ),
        packageId:
          (req.data.packageId || "").trim() ||
          process.env.CPI_PACKAGE_ID ||
          DEFAULT_PACKAGE_ID,
        pushOnly: Boolean(req.data?.pushOnly),
        rawZipBase64,
        requestedName,
        versionMode: versionSpec.mode,
        requestedVersion: versionSpec.saveAsVersion,
        deployedVersion: null,
        savedVersion: null,
        artifactId: null,
        artifactName: null,
        attempts: [],
        status: "RUNNING",
        phase: "Queued..."
      };

      deployments.set(d.deploymentId, d);

      // Not awaited: the UI polls deploymentStatus
      runDeployment(d, prompt, flowJson);

      return publicDeployment(d);
    }
  );

  this.on(
    "getTenantArtifactVersion",
    async (req) => {
      const flowName = (req.data?.flowName || "").trim();
      if (!flowName) {
        return JSON.stringify({ configured: tenant.isTenantConfigured(), exists: false, version: null, nextAutoVersion: "1.0.0" });
      }
      const artifactId = artifactIdFor(flowName);
      const packageId = (req.data?.packageId || "").trim() || process.env.CPI_PACKAGE_ID || DEFAULT_PACKAGE_ID;
      if (!tenant.isTenantConfigured()) {
        return JSON.stringify({ configured: false, artifactId, packageId, exists: false, version: null, nextAutoVersion: "1.0.0" });
      }
      try {
        const info = await fetchTenantArtifactVersion(getDeployer(), { packageId, artifactId });
        return JSON.stringify({ configured: true, artifactId, packageId, ...info });
      } catch (err) {
        return req.error(502, describeCpiError(err));
      }
    }
  );

  this.on(
    "listPackageArtifacts",
    async (req) => {
      const packageId = (req.data?.packageId || "").trim() || process.env.CPI_PACKAGE_ID || DEFAULT_PACKAGE_ID;
      if (!tenant.isTenantConfigured()) {
        return req.error(400, "The CPI tenant API is not configured yet.");
      }
      try {
        const artifacts = await listPackageArtifacts(getDeployer(), packageId);
        return JSON.stringify({ packageId, artifacts });
      } catch (err) {
        return req.error(502, describeCpiError(err));
      }
    }
  );

  this.on(
    "importFlowFromZip",
    async (req) => {
      const fileName = String(req.data?.fileName || "ImportedFlow.zip");
      const contentBase64 = String(req.data?.contentBase64 || "");
      const autoArrange = req.data?.autoArrange !== false;
      if (!contentBase64) {
        return req.error(400, "contentBase64 is required.");
      }
      try {
        const buffer = Buffer.from(contentBase64, "base64");
        const result = await importIflowArchive(buffer, { fileName, autoArrange });
        return JSON.stringify(result);
      } catch (err) {
        return req.error(400, err.message);
      }
    }
  );

  this.on(
    "importFlowFromCpi",
    async (req) => {
      const packageId = (req.data?.packageId || "").trim() || process.env.CPI_PACKAGE_ID || DEFAULT_PACKAGE_ID;
      const artifactId = (req.data?.artifactId || "").trim();
      const version = (req.data?.version || "").trim() || "active";
      const autoArrange = req.data?.autoArrange !== false;
      if (!artifactId) {
        return req.error(400, "artifactId is required.");
      }
      if (!tenant.isTenantConfigured()) {
        return req.error(400, "The CPI tenant API is not configured yet.");
      }
      try {
        const deployer = getDeployer();
        const zipBuffer = await pullArtifactFromCpi(deployer, { artifactId, version });
        const result = await importIflowArchive(zipBuffer, {
          fileName: `${artifactId}.zip`,
          autoArrange
        });
        return JSON.stringify({ ...result, packageId, pulledArtifactId: artifactId, pulledVersion: version });
      } catch (err) {
        return req.error(502, err.response ? describeCpiError(err) : err.message);
      }
    }
  );

  this.on(
    "fixAndRedeploy",
    async (req) => {

      const d =
        deployments.get(req.data?.deploymentId);

      if (!d) {
        return req.error(404, "Unknown deployment. It may have been lost after a server restart.");
      }

      if (d.status === "RUNNING") {
        return req.error(409, "This deployment is still running.");
      }

      if (!publicDeployment(d).canFix) {
        return req.error(
          400,
          d.attempts.length >= MAX_DEPLOY_ATTEMPTS
            ? `Maximum of ${MAX_DEPLOY_ATTEMPTS} attempts reached. Adjust the scenario and deploy again.`
            : "This deployment has not failed, nothing to fix."
        );
      }

      const last =
        d.attempts[d.attempts.length - 1];

      // If the AI step itself failed there is no JSON to correct,
      // so retry with the original prompt
      const prompt =
        last.aiJson ? buildFixPrompt(d) : d.prompt;

      updateDeployment(d, { status: "RUNNING", phase: "Queued for fix..." });

      runDeployment(d, prompt);

      return publicDeployment(d);
    }
  );

  this.on(
    "deploymentStatus",
    (req) => {

      const d =
        deployments.get(req.data?.deploymentId);

      if (!d) {
        return req.error(404, "Unknown deployment. It may have been lost after a server restart.");
      }

      return publicDeployment(d);
    }
  );

  // Flows currently in ERROR on the tenant, with SAP's reason
  this.on(
    "listDeploymentErrors",
    async (req) => {

      try {

        const deployer =
          getDeployer();

        const artifacts =
          await deployer.listArtifacts({ status: "ERROR" });

        return Promise.all(
          artifacts.map(async (a) => {

            let error = null;

            try {
              error = errorText(await deployer.getArtifactError(a.Id));
            } catch (e) {
              error = `Could not load details: ${describeCpiError(e)}`;
            }

            return {
              artifactId: a.Id,
              artifactName: a.Name,
              deployedBy: a.DeployedBy,
              deployedOn: a.DeployedOn,
              error: error || "No details reported by SAP."
            };
          })
        );

      } catch (error) {
        return req.error(
          error.response ? 502 : 400,
          error.response ? describeCpiError(error) : error.message
        );
      }
    }
  );

  function normalizeResourceNames(aiJson) {

    if (
        !aiJson ||
        !Array.isArray(aiJson.resources)
    ) {
        return aiJson;
    }

    aiJson.resources =
        aiJson.resources.map(resource => {

            if (
                !resource ||
                typeof resource.name !== "string"
            ) {
                return resource;
            }

            let name =
                resource.name.trim();

            // Remove leading slash
            name =
                name.replace(/^\/+/, "");

            // Remove duplicated resource directory
            if (
                resource.type &&
                name.startsWith(
                    `${resource.type}/`
                )
            ) {
                name =
                    name.substring(
                        resource.type.length + 1
                    );
            }

            resource.name = name;

            return resource;
        });

    return aiJson;
}

});