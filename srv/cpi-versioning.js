/**
 * Helpers for SAP Cloud Integration (CPI) design-time artifact versioning
 * (Save as Version + semantic version bumping).
 */

function escapeODataString(value) {
  return String(value).replace(/'/g, "''");
}

/**
 * Computes the next patch version from a tenant artifact's current version.
 * New or "Active" (draft-only) artifacts start at "1.0.0".
 *
 * @param {string|null|undefined} currentVersion
 * @returns {string}
 */
function nextSemanticVersion(currentVersion) {
  const raw = typeof currentVersion === "string" ? currentVersion.trim() : "";
  if (!raw || /^active$/i.test(raw)) {
    return "1.0.0";
  }

  const parts = raw.split(".");
  if (parts.length >= 3 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1]) && /^\d+$/.test(parts[2])) {
    return `${parts[0]}.${parts[1]}.${Number(parts[2]) + 1}`;
  }
  if (parts.length === 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
    return `${parts[0]}.${parts[1]}.1`;
  }
  if (/^\d+$/.test(raw)) {
    return `${raw}.0.1`;
  }

  return "1.0.0";
}

/**
 * Validates an explicit version identifier for SaveAsVersion.
 *
 * @param {string} version
 * @returns {string}
 */
function validateSaveAsVersion(version) {
  const trimmed = typeof version === "string" ? version.trim() : "";
  if (!trimmed) {
    throw new Error("A version string (for example 1.0.0) is required when saving a specific version.");
  }
  if (/^active$/i.test(trimmed)) {
    throw new Error("Cannot save a snapshot named 'active'. Choose 'Overwrite Active draft' or supply a version number such as 1.0.0.");
  }
  if (trimmed.length > 64 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed)) {
    throw new Error("Version may only contain letters, digits, '.', '_', and '-', and must start with a letter or digit.");
  }
  return trimmed;
}

/**
 * Validates an SAP CPI integration flow / artifact name against CPI naming rules.
 * Must start with a letter or '_', contain only letters, digits, spaces, '_', '.', '-',
 * and must not end with '.'.
 *
 * @param {string} name
 * @returns {string}
 */
function validateArtifactName(name) {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (!trimmed) {
    throw new Error("Artifact name is required.");
  }
  if (!/^[A-Za-z_][A-Za-z0-9 _.-]*$/.test(trimmed) || trimmed.endsWith(".")) {
    throw new Error(
      "Name must begin with a letter or '_', contain only letters, digits, spaces, '_', '.', or '-', and not end with '.'."
    );
  }
  return trimmed;
}

/**
 * Normalizes requested version mode and optional explicit version string.
 *
 * @param {object} [params]
 * @param {string} [params.versionMode] 'active' | 'auto' | 'custom'
 * @param {string} [params.saveAsVersion]
 * @returns {{ mode: 'active'|'auto'|'custom', saveAsVersion: string|null }}
 */
function normalizeVersionRequest({ versionMode, saveAsVersion } = {}) {
  const rawMode = typeof versionMode === "string" ? versionMode.trim().toLowerCase() : "";
  const rawVer = typeof saveAsVersion === "string" ? saveAsVersion.trim() : "";

  if (!rawMode) {
    if (!rawVer || /^active$/i.test(rawVer)) {
      return { mode: "active", saveAsVersion: null };
    }
    return { mode: "custom", saveAsVersion: validateSaveAsVersion(rawVer) };
  }

  if (rawMode === "active") {
    return { mode: "active", saveAsVersion: null };
  }
  if (rawMode === "auto") {
    return { mode: "auto", saveAsVersion: null };
  }
  if (rawMode === "custom") {
    return { mode: "custom", saveAsVersion: validateSaveAsVersion(rawVer) };
  }

  throw new Error(`Unsupported versionMode "${versionMode}". Expected "active", "auto", or "custom".`);
}

/**
 * Looks up an artifact's current version inside a CPI Integration Package.
 * Queries the package's IntegrationDesigntimeArtifacts collection rather than
 * `(Id='...',Version='active')` so numeric versions (e.g. "1.0.2") are
 * returned instead of the literal string "active".
 *
 * @param {object} deployer CpiDeployer instance
 * @param {{ packageId: string, artifactId: string }} opts
 */
async function fetchTenantArtifactVersion(deployer, { packageId, artifactId }) {
  if (!packageId || !artifactId) {
    return { exists: false, version: null, nextAutoVersion: "1.0.0" };
  }

  const encodedPkg = encodeURIComponent(escapeODataString(packageId));
  let response;
  try {
    response = await deployer._request({
      method: "GET",
      url: `/api/v1/IntegrationPackages('${encodedPkg}')/IntegrationDesigntimeArtifacts`,
      headers: { Accept: "application/json" }
    });
  } catch (error) {
    if (error.response?.status === 404) {
      return { exists: false, version: null, nextAutoVersion: "1.0.0" };
    }
    throw error;
  }

  const body = response.data || {};
  const list = Array.isArray(body.value)
    ? body.value
    : (Array.isArray(body.d?.results) ? body.d.results : []);
  const match = list.find((item) => item && item.Id === artifactId);

  if (!match) {
    return { exists: false, version: null, nextAutoVersion: "1.0.0" };
  }

  const currentVersion = match.Version || "Active";
  return {
    exists: true,
    version: currentVersion,
    nextAutoVersion: nextSemanticVersion(currentVersion)
  };
}

module.exports = {
  nextSemanticVersion,
  validateSaveAsVersion,
  validateArtifactName,
  normalizeVersionRequest,
  fetchTenantArtifactVersion
};
