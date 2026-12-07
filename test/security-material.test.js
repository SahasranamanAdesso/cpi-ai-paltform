const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const root = path.join(__dirname, "..");
const {
  extractSecurityMaterial,
  redactSecurityMaterial
} = require(path.join(root, "srv", "security-material.js"));
const {
  fromJson,
  validate,
  getRequiredInputs,
  applyInputs,
  withDraftPlaceholders
} = require("@cpi-ai/compiler");

const PASSWORD = "S3cret!pw";

// A flow as the AI returns it: one credential from the prompt, used by the
// mid-flow call; the receiver endpoint and its credential are left open
function aiDraft(overrides = {}) {
  return {
    name: "OrderSync",
    sender: { type: "HTTPS", config: { address: "/api/orders", system: "Postman" } },
    components: [
      {
        id: "call1",
        type: "HttpCall",
        config: { name: "CAP", url: "", method: "GET", authentication: "Basic", credentialName: "CAP_Creds" }
      }
    ],
    receiver: {
      type: "HTTP",
      config: { url: "", authentication: "Basic", credentialName: "", system: "S4" }
    },
    connections: [{ from: "sender", to: "call1" }, { from: "call1", to: "receiver" }],
    resources: [],
    securityMaterial: [
      { kind: "UserCredential", name: "CAP_Creds", user: "api-user", password: PASSWORD, description: "CAP" }
    ],
    ...overrides
  };
}

test("extractSecurityMaterial removes passwords from the flow and returns them separately", () => {
  const { json, material } = extractSecurityMaterial(aiDraft());

  assert.equal(material.length, 1);
  assert.deepEqual(material[0], {
    kind: "UserCredential",
    name: "CAP_Creds",
    user: "api-user",
    password: PASSWORD,
    description: "CAP"
  });
  assert.equal("securityMaterial" in json, false);
  assert.equal(JSON.stringify(json).includes(PASSWORD), false);
});

test("extractSecurityMaterial does not mutate its input", () => {
  const draft = aiDraft();
  extractSecurityMaterial(draft);
  assert.equal(draft.securityMaterial[0].password, PASSWORD);
});

test("a flow without credentials yields no material", () => {
  const draft = aiDraft();
  delete draft.securityMaterial;
  const { json, material } = extractSecurityMaterial(draft);
  assert.deepEqual(material, []);
  assert.equal(json.name, "OrderSync");
});

test("redactSecurityMaterial masks passwords and keeps the rest", () => {
  const redacted = redactSecurityMaterial(aiDraft());
  assert.equal(redacted.securityMaterial[0].password, "********");
  assert.equal(redacted.securityMaterial[0].user, "api-user");
  assert.equal(JSON.stringify(redacted).includes(PASSWORD), false);
});

test("malformed or unsafe credentials are rejected with a message that never shows the password", () => {
  const first = aiDraft().securityMaterial[0];
  const cases = {
    "wrong kind": aiDraft({ securityMaterial: [{ ...first, kind: "OAuth2ClientCredential" }] }),
    "name with spaces": aiDraft({ securityMaterial: [{ ...first, name: "my creds" }] }),
    "missing user": aiDraft({ securityMaterial: [{ ...first, user: "" }] }),
    "missing password": aiDraft({ securityMaterial: [{ ...first, password: "" }] }),
    "masked password": aiDraft({ securityMaterial: [{ ...first, password: "********" }] }),
    "duplicate name": aiDraft({ securityMaterial: [first, first] }),
    "not an array": aiDraft({ securityMaterial: { kind: "UserCredential" } }),
    "unused entry": aiDraft({ securityMaterial: [{ ...first, name: "Unused_Creds" }] }),
    "password in config": aiDraft({
      components: [{ id: "call1", type: "HttpCall", config: { url: "", authentication: "Basic", credentialName: "CAP_Creds", note: `pw ${PASSWORD}` } }]
    }),
    "password in resource": aiDraft({
      resources: [{ type: "groovy", name: "a.groovy", content: `def p = '${PASSWORD}'` }]
    })
  };

  for (const [label, draft] of Object.entries(cases)) {
    assert.throws(() => extractSecurityMaterial(draft), (error) => {
      assert.equal(error.message.includes(PASSWORD), false, `${label}: message leaks the password`);
      return true;
    }, label);
  }
});

test("compiler input helpers work on the platform's draft shape", () => {
  const { json, material } = extractSecurityMaterial(aiDraft());

  // Credentials the prompt defines are already referenced, so only the
  // endpoint URLs and the open receiver credential are still missing
  const missing = getRequiredInputs(json).map(i => i.key).sort();
  assert.deepEqual(missing, ["call1.url", "receiver.credentialName", "receiver.url"]);
  assert.equal(material.length, 1);

  const placeholders = fromJson(withDraftPlaceholders(json));
  assert.equal(validate(placeholders).valid, true);

  const completed = applyInputs(json, {
    "receiver.url": "https://s4.example.com/api",
    "receiver.credentialName": "S4_Creds",
    "call1.url": "https://cap.example.com/orders"
  });
  assert.equal(validate(fromJson(completed)).valid, true);
});

test("applyInputs rejects unknown keys and non-http(s) URLs", () => {
  const { json } = extractSecurityMaterial(aiDraft());
  assert.throws(() => applyInputs(json, { "bogus.field": "x" }), /Unknown input/);
  assert.throws(() => applyInputs(json, { "receiver.url": "not-a-url" }), /absolute http\(s\) URL/);
});

test("applyInputs and withDraftPlaceholders leave the draft unchanged", () => {
  const { json } = extractSecurityMaterial(aiDraft());
  const before = JSON.stringify(json);
  applyInputs(json, { "receiver.url": "https://s4.example.com/api" });
  withDraftPlaceholders(json);
  assert.equal(JSON.stringify(json), before);
});
