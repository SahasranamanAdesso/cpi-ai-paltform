/**
 * CPI tenant client - lists Security Material (User Credentials, OAuth2
 * Client Credentials, Keystore entries) so the UI can offer real names
 * instead of the AI inventing them.
 *
 * Uses the Cloud Integration OData API (/api/v1/...) through a SAP BTP
 * destination (default name "bpa-integration", or CPI_DESTINATION_NAME).
 * The destination holds the tenant URL and the OAuth2 client credentials;
 * the SAP Cloud SDK resolves it and attaches the token, so this module
 * never sees a client secret. The same destination is used by cpi-ai-deployer.
 *
 * The destination's technical user must be allowed to read security
 * material, otherwise the tenant answers 403.
 */

const { executeHttpRequest } = require("@sap-cloud-sdk/http-client");

const DEFAULT_DESTINATION_NAME = "bpa-integration";

/** RequiredInput kind -> Security Content entity set + how to read each entry. */
const SECURITY_MATERIAL = {
  UserCredential: {
    entitySet: "UserCredentials",
    toItem: (e) => ({ name: e.Name, description: e.Description || e.Kind || "" })
  },
  OAuth2ClientCredential: {
    entitySet: "OAuth2ClientCredentials",
    toItem: (e) => ({ name: e.Name, description: e.Description || e.TokenServiceUrl || "" })
  },
  KeystoreAlias: {
    entitySet: "KeystoreEntries",
    toItem: (e) => ({ name: e.Alias, description: e.Type || e.Owner || "" })
  }
};

/** Destination name for the CPI tenant: CPI_DESTINATION_NAME, else "bpa-integration". */
function resolveDestinationName() {
  return (process.env.CPI_DESTINATION_NAME || "").trim() || DEFAULT_DESTINATION_NAME;
}

/**
 * One request to the CPI tenant through the destination. `config.url` is
 * relative to the destination URL. HTTP errors keep `error.response`; other
 * failures (destination missing, token not fetched) name the destination.
 */
async function cpiRequest(config) {
  const destinationName = resolveDestinationName();
  try {
    return await executeHttpRequest({ destinationName }, config);
  } catch (error) {
    if (error.response) throw error;
    throw Object.assign(
      new Error(`CPI destination "${destinationName}" could not be used: ${error.message}`),
      { cause: error }
    );
  }
}

/** True when a destination name is set (the default always is). Use the connection test to check the destination. */
function isTenantConfigured() {
  return resolveDestinationName().length > 0;
}

/**
 * Lists security material of one kind from the tenant.
 *
 * @param {"UserCredential"|"OAuth2ClientCredential"|"KeystoreAlias"} kind
 * @returns {Promise<Array<{ name: string, description: string }>>}
 */
async function listSecurityMaterial(kind) {
  const spec = SECURITY_MATERIAL[kind];
  if (!spec) {
    throw new Error(`No security material lookup for kind "${kind}"`);
  }
  const response = await cpiRequest({
    method: "GET",
    url: `/api/v1/${spec.entitySet}`,
    headers: { Accept: "application/json" }
  });
  const entries = response.data?.d?.results || response.data?.value || [];
  return entries
    .map(spec.toItem)
    .filter((item) => item.name)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ----------------------------------------------------------------
// Creating security material (writes)
//
// Needs a service key whose role collection allows WRITING security
// material (a different permission from the read-only listing above).
// Same CSRF handshake CpiDeployer uses for its POSTs.
// ----------------------------------------------------------------

// Set-Cookie lines carry attributes (Path, HttpOnly, ...). Only the
// name=value pairs are sent back, joined the way a Cookie header expects.
function cookieHeader(setCookie) {
  return [].concat(setCookie || [])
    .map((line) => String(line).split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

async function writeHeaders() {
  const handshake = await cpiRequest({
    method: "GET",
    url: "/api/v1/UserCredentials",
    headers: { "X-CSRF-Token": "Fetch", Accept: "application/json" }
  });
  return {
    "X-CSRF-Token": handshake.headers["x-csrf-token"],
    Cookie: cookieHeader(handshake.headers["set-cookie"]),
    "Content-Type": "application/json",
    Accept: "application/json"
  };
}

/** Readable message for a failed create/update; never includes the password. */
function describeWriteError(error, name) {
  const status = error.response?.status;
  if (status === 401 || status === 403) {
    return "The CPI destination's user is not allowed to create security material. " +
      "Grant it write access to security material (e.g. WorkspaceArtifactsWrite / security content write) and try again.";
  }
  if (status === 409) {
    return `A credential named "${name}" already exists on the tenant.`;
  }
  const detail = error.response?.data?.error?.message?.value || error.response?.data?.error?.message;
  return `Creating "${name}" failed${status ? ` (HTTP ${status})` : ""}${detail ? `: ${detail}` : `: ${error.message}`}`;
}

/** True when a User Credential with this name exists on the tenant. */
async function userCredentialExists(name) {
  const all = await listSecurityMaterial("UserCredential");
  return all.some((m) => m.name === name);
}

/**
 * Reads one integration package. Used by the Settings connection test, which
 * checks the destination, the authentication and the package in one call.
 * @param {string} packageId
 */
async function getIntegrationPackage(packageId) {
  return cpiRequest({
    method: "GET",
    url: `/api/v1/IntegrationPackages('${encodeURIComponent(packageId)}')`,
    headers: { Accept: "application/json" },
    timeout: 20000
  });
}

/**
 * Creates a User Credential (Basic auth).
 * @param {{ name: string, user: string, password: string, description?: string }} material
 */
async function createUserCredential({ name, user, password, description }) {
  try {
    await cpiRequest({
      method: "POST",
      url: "/api/v1/UserCredentials",
      data: { Name: name, Kind: "default", Description: description || "", User: user, Password: password, CompanyId: "" },
      headers: await writeHeaders()
    });
  } catch (error) {
    throw new Error(describeWriteError(error, name));
  }
}

/**
 * Overwrites an existing User Credential's user/password.
 * @param {{ name: string, user: string, password: string, description?: string }} material
 */
async function updateUserCredential({ name, user, password, description }) {
  try {
    await cpiRequest({
      method: "PUT",
      url: `/api/v1/UserCredentials('${encodeURIComponent(name)}')`,
      data: { Name: name, Kind: "default", Description: description || "", User: user, Password: password, CompanyId: "" },
      headers: await writeHeaders()
    });
  } catch (error) {
    throw new Error(describeWriteError(error, name));
  }
}

module.exports = {
  SECURITY_MATERIAL_KINDS: Object.keys(SECURITY_MATERIAL),
  DEFAULT_DESTINATION_NAME,
  resolveDestinationName,
  isTenantConfigured,
  getIntegrationPackage,
  listSecurityMaterial,
  userCredentialExists,
  createUserCredential,
  updateUserCredential
};

