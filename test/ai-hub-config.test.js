const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const root = path.join(__dirname, "..");
const {
  DEFAULT_AI_HUB_URL,
  AVAILABLE_MODELS,
  SLOTS,
  isSovereignModel,
  readSlot,
  resolveSlotInput,
  validateSlot,
  getAiHubConfigs
} = require(path.join(root, "srv", "ai-hub-config.js"));

test("default primary, secondary, and dropdown models are all sovereign", () => {
  assert.ok(AVAILABLE_MODELS.length >= 2);
  for (const model of AVAILABLE_MODELS) {
    assert.equal(isSovereignModel(model), true, `expected sovereign model: ${model}`);
  }
  assert.equal(SLOTS.primary.defaultModel, "qwen-3.6-35b-sovereign");
  assert.equal(SLOTS.secondary.defaultModel, "deepseek-v4-flash-sovereign");
  assert.equal(isSovereignModel(SLOTS.primary.defaultModel), true);
  assert.equal(isSovereignModel(SLOTS.secondary.defaultModel), true);
});

test("readSlot falls back to sovereign defaults and default AI Hub URL", () => {
  const primary = readSlot("primary", { AI_HUB_API_KEY: "sk-test-1" });
  const secondary = readSlot("secondary", { AI_HUB_SECONDARY_API_KEY: "sk-test-2" });

  assert.equal(primary.model, "qwen-3.6-35b-sovereign");
  assert.equal(primary.url, DEFAULT_AI_HUB_URL);
  assert.equal(secondary.model, "deepseek-v4-flash-sovereign");
  assert.equal(secondary.url, DEFAULT_AI_HUB_URL);
});

test("resolveSlotInput keeps saved key when blank and defaults empty model to sovereign", () => {
  const env = {
    AI_HUB_API_KEY: "sk-saved",
    AI_HUB_MODEL: "qwen-3.6-35b-sovereign"
  };

  const resolved = resolveSlotInput("primary", { apiKey: "", url: "https://example.test/v1/", model: "" }, env);
  assert.equal(resolved.apiKey, "sk-saved");
  assert.equal(resolved.url, "https://example.test/v1");
  assert.equal(resolved.model, "qwen-3.6-35b-sovereign");
});

test("validateSlot accepts sovereign models and rejects non-sovereign models", () => {
  assert.equal(
    validateSlot({ label: "Primary", url: DEFAULT_AI_HUB_URL, model: "qwen-3.6-35b-sovereign" }),
    null
  );
  assert.equal(
    validateSlot({ label: "Secondary", url: DEFAULT_AI_HUB_URL, model: "deepseek-v4-flash-sovereign" }),
    null
  );
  assert.match(
    validateSlot({ label: "Primary", url: DEFAULT_AI_HUB_URL, model: "claude-sonnet-4-6" }),
    /not a sovereign model/
  );
  assert.match(
    validateSlot({ label: "Secondary", url: DEFAULT_AI_HUB_URL, model: "gpt-5" }),
    /not a sovereign model/
  );
  assert.match(
    validateSlot({ label: "Primary", url: "ftp://bad", model: "qwen-3.6-35b-sovereign" }),
    /http:\/\/ or https:\/\//
  );
});

test("getAiHubConfigs returns configured sovereign slots and rejects non-sovereign overrides", () => {
  assert.throws(() => getAiHubConfigs({}), /AI Hub is not configured/);

  const onlyPrimary = getAiHubConfigs({ AI_HUB_API_KEY: "sk-primary" });
  assert.equal(onlyPrimary.length, 1);
  assert.equal(onlyPrimary[0].model, "qwen-3.6-35b-sovereign");

  const both = getAiHubConfigs({
    AI_HUB_API_KEY: "sk-primary",
    AI_HUB_SECONDARY_API_KEY: "sk-secondary"
  });
  assert.deepEqual(
    both.map((c) => [c.slot, c.model]),
    [
      ["primary", "qwen-3.6-35b-sovereign"],
      ["secondary", "deepseek-v4-flash-sovereign"]
    ]
  );

  assert.throws(
    () =>
      getAiHubConfigs({
        AI_HUB_API_KEY: "sk-primary",
        AI_HUB_SECONDARY_API_KEY: "sk-secondary",
        AI_HUB_SECONDARY_MODEL: "claude-sonnet-5"
      }),
    /Secondary: "claude-sonnet-5" is not a sovereign model/
  );
});
