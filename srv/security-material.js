/**
 * Credentials the user types into the prompt (user name + password).
 *
 * The AI reports them in a top-level "securityMaterial" array. The
 * compiler does not know that property, so it is taken out of the JSON
 * here, before fromJson(). The flow itself only ever refers to the
 * credential by name (credentialName on an adapter).
 *
 * A password must never reach the flow JSON, a ZIP, a log line or the
 * browser. These helpers enforce that: extractSecurityMaterial() throws
 * when a password shows up anywhere else, which the AI retry loop reports
 * back to the model as a compiler error.
 *
 * Shape the AI returns:
 *   "securityMaterial": [
 *     { "kind": "UserCredential", "name": "CAP_Creds",
 *       "user": "api-user", "password": "...", "description": "..." }
 *   ]
 */

// Only User Credentials can be created on the tenant from a prompt
const KIND = "UserCredential";

// CPI names: letters, digits, "_", "-", "."
const NAME_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;

// Same threshold scrubText() uses: shorter strings are too ambiguous to search for
const MIN_SECRET_LENGTH = 3;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Every credentialName used by an adapter or component in the flow
function collectCredentialReferences(value, names = new Set()) {
  if (Array.isArray(value)) {
    value.forEach((item) => collectCredentialReferences(item, names));
  } else if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (key === "credentialName" && typeof item === "string" && item.trim()) {
        names.add(item.trim());
      } else {
        collectCredentialReferences(item, names);
      }
    }
  }
  return names;
}

// Every string value in the flow, with its location (for error messages)
function* stringsIn(value, path = "") {
  if (typeof value === "string") {
    yield { value, path };
  } else if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      yield* stringsIn(value[i], `${path}[${i}]`);
    }
  } else if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      yield* stringsIn(item, path ? `${path}.${key}` : key);
    }
  }
}

/**
 * Splits the credentials out of the AI JSON.
 *
 * @param {object} json  AI JSON, possibly with "securityMaterial"
 * @returns {{ json: object, material: Array<{kind, name, user, password, description}> }}
 *          json has no securityMaterial and no passwords; material holds
 *          the credentials to create on the tenant (server-side only).
 * @throws  when an entry is malformed, unused, or a password is written
 *          anywhere but in its securityMaterial entry.
 */
function extractSecurityMaterial(json) {

  if (!isObject(json)) {
    throw new Error("The flow JSON must be an object.");
  }

  const { securityMaterial, ...flow } = json;

  if (securityMaterial === undefined || securityMaterial === null) {
    return { json: flow, material: [] };
  }

  if (!Array.isArray(securityMaterial)) {
    throw new Error('"securityMaterial" must be an array.');
  }

  const material = [];
  const names = new Set();

  securityMaterial.forEach((entry, index) => {

    const where = `securityMaterial[${index}]`;

    if (!isObject(entry)) {
      throw new Error(`${where} must be an object.`);
    }

    if (entry.kind !== KIND) {
      throw new Error(`${where}.kind must be "${KIND}". No other kind of credential can be created from a prompt.`);
    }

    const name = typeof entry.name === "string" ? entry.name.trim() : "";

    if (!NAME_PATTERN.test(name)) {
      throw new Error(`${where}.name must be 1-128 letters, digits, "_", "-" or "." (got "${name}").`);
    }

    if (names.has(name)) {
      throw new Error(`"${name}" is listed in securityMaterial more than once.`);
    }

    names.add(name);

    const user = typeof entry.user === "string" ? entry.user.trim() : "";

    if (!user) {
      throw new Error(`${where}.user is required for "${name}".`);
    }

    const password = typeof entry.password === "string" ? entry.password : "";

    if (!password) {
      throw new Error(`${where}.password is required for "${name}".`);
    }

    // The mask shown in a retry prompt must never be treated as the real value
    if (/^\*+$/.test(password)) {
      throw new Error(
        `${where}.password for "${name}" is a placeholder. Copy the real password from the user's request.`
      );
    }

    material.push({
      kind: KIND,
      name,
      user,
      password,
      description: typeof entry.description === "string" ? entry.description : ""
    });
  });

  const referenced = collectCredentialReferences(flow);

  for (const m of material) {
    if (!referenced.has(m.name)) {
      throw new Error(
        `securityMaterial "${m.name}" is not used. Set credentialName to "${m.name}" on the adapter that uses it.`
      );
    }
  }

  for (const m of material) {
    if (m.password.length < MIN_SECRET_LENGTH) {
      continue;
    }
    for (const { value, path } of stringsIn(flow)) {
      if (value.includes(m.password)) {
        throw new Error(
          `The password for "${m.name}" must not appear in the flow (found in ${path}). ` +
          "Keep passwords only in securityMaterial[].password."
        );
      }
    }
  }

  return { json: flow, material };
}

/**
 * Copy of the AI JSON that is safe to log or send to the browser: the
 * passwords in securityMaterial are replaced by ********.
 */
function redactSecurityMaterial(json) {

  if (!isObject(json) || !Array.isArray(json.securityMaterial)) {
    return json;
  }

  return {
    ...json,
    securityMaterial: json.securityMaterial.map((entry) =>
      isObject(entry) && entry.password
        ? { ...entry, password: "********" }
        : entry
    )
  };
}

module.exports = {
  extractSecurityMaterial,
  redactSecurityMaterial
};
