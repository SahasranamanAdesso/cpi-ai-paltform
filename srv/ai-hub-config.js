/**
 * AI Hub slot configuration and sovereign-model enforcement.
 *
 * Both the primary and secondary (fallback) slots are restricted to
 * sovereign models (ending in "-sovereign").
 */

const DEFAULT_AI_HUB_URL = "https://adesso-ai-hub.3asabc.de/v1";

// Offered in the model dropdown. Any other "-sovereign" model can be typed in.
const AVAILABLE_MODELS = [
  "qwen-3.6-35b-sovereign",
  "deepseek-v4-flash-sovereign"
];

const SLOTS = {
  primary: {
    prefix: "AI_HUB",
    label: "Primary",
    defaultModel: "qwen-3.6-35b-sovereign"
  },
  secondary: {
    prefix: "AI_HUB_SECONDARY",
    label: "Secondary",
    defaultModel: "deepseek-v4-flash-sovereign"
  }
};

function normalizeUrl(url) {
  return (url || "").trim().replace(/\/+$/, "");
}

function isSovereignModel(model) {
  return /-sovereign$/i.test((model || "").trim());
}

function readSlot(slot, env = process.env) {
  const { prefix, label, defaultModel } = SLOTS[slot];

  return {
    slot,
    label,
    apiKey: env[`${prefix}_API_KEY`] || "",
    url: normalizeUrl(env[`${prefix}_URL`]) || DEFAULT_AI_HUB_URL,
    model: (env[`${prefix}_MODEL`] || "").trim() || defaultModel
  };
}

// Resolves one slot from the dialog. An empty key means
// "keep the key that is already configured".
function resolveSlotInput(slot, data = {}, env = process.env) {
  const current = readSlot(slot, env);

  return {
    slot,
    label: SLOTS[slot].label,
    apiKey: (data.apiKey || "").trim() || current.apiKey,
    url: normalizeUrl(data.url) || DEFAULT_AI_HUB_URL,
    model: (data.model || "").trim() || SLOTS[slot].defaultModel
  };
}

function validateSlot(config) {
  if (!/^https?:\/\/\S+$/.test(config.url)) {
    return `${config.label}: the URL must start with http:// or https://`;
  }

  if (!isSovereignModel(config.model)) {
    return (
      `${config.label}: "${config.model}" is not a sovereign model. ` +
      'Both primary and secondary models must be sovereign (ending in "-sovereign").'
    );
  }

  return null;
}

// Configured slots in the order they should be tried
function getAiHubConfigs(env = process.env) {
  const configs = ["primary", "secondary"]
    .map((slot) => readSlot(slot, env))
    .filter((c) => c.apiKey);

  if (!configs.length) {
    throw new Error(
      "AI Hub is not configured yet. Click the gear icon at " +
      "the top right of iFlow Studio and enter an API key."
    );
  }

  const invalid = configs.map(validateSlot).find(Boolean);
  if (invalid) {
    throw new Error(invalid);
  }

  return configs;
}

module.exports = {
  DEFAULT_AI_HUB_URL,
  AVAILABLE_MODELS,
  SLOTS,
  normalizeUrl,
  isSovereignModel,
  readSlot,
  resolveSlotInput,
  validateSlot,
  getAiHubConfigs
};
