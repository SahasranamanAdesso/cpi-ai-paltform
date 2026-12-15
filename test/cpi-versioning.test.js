const test = require("node:test");
const assert = require("node:assert/strict");
const { CpiDeployer, resolveCredentials } = require("@david10ten/deployer");
const {
  nextSemanticVersion,
  validateSaveAsVersion,
  validateArtifactName,
  normalizeVersionRequest,
  fetchTenantArtifactVersion
} = require("../srv/cpi-versioning");

test("nextSemanticVersion increments semantic versions and handles Active/empty drafts", () => {
  assert.equal(nextSemanticVersion(null), "1.0.0");
  assert.equal(nextSemanticVersion(""), "1.0.0");
  assert.equal(nextSemanticVersion("Active"), "1.0.0");
  assert.equal(nextSemanticVersion("active"), "1.0.0");
  assert.equal(nextSemanticVersion("1.0.0"), "1.0.1");
  assert.equal(nextSemanticVersion("1.0.9"), "1.0.10");
  assert.equal(nextSemanticVersion("2.3"), "2.3.1");
  assert.equal(nextSemanticVersion("3"), "3.0.1");
});

test("validateSaveAsVersion enforces valid SAP version identifiers", () => {
  assert.equal(validateSaveAsVersion(" 1.0.5 "), "1.0.5");
  assert.equal(validateSaveAsVersion("1.2.0-rc1"), "1.2.0-rc1");
  assert.throws(() => validateSaveAsVersion(""), /required/i);
  assert.throws(() => validateSaveAsVersion("active"), /active/i);
  assert.throws(() => validateSaveAsVersion("Active"), /active/i);
  assert.throws(() => validateSaveAsVersion("1.0.0' or '1'='1"), /only contain/i);
});

test("validateArtifactName enforces SAP CPI naming conventions", () => {
  assert.equal(validateArtifactName(" Order_Sync-1.0 "), "Order_Sync-1.0");
  assert.equal(validateArtifactName("_Internal_Flow"), "_Internal_Flow");
  assert.throws(() => validateArtifactName(""), /required/i);
  assert.throws(() => validateArtifactName("1InvalidStart"), /Name must begin/);
  assert.throws(() => validateArtifactName("Bad.End."), /not end with '.'/);
  assert.throws(() => validateArtifactName("Bad/Slash"), /Name must begin/);
});

test("normalizeVersionRequest supports active, auto, and custom modes", () => {
  assert.deepEqual(normalizeVersionRequest({}), { mode: "active", saveAsVersion: null });
  assert.deepEqual(normalizeVersionRequest({ versionMode: "active" }), { mode: "active", saveAsVersion: null });
  assert.deepEqual(normalizeVersionRequest({ versionMode: "auto" }), { mode: "auto", saveAsVersion: null });
  assert.deepEqual(normalizeVersionRequest({ versionMode: "custom", saveAsVersion: "1.4.2" }), {
    mode: "custom",
    saveAsVersion: "1.4.2"
  });
  assert.deepEqual(normalizeVersionRequest({ saveAsVersion: "2.0.0" }), {
    mode: "custom",
    saveAsVersion: "2.0.0"
  });
  assert.throws(() => normalizeVersionRequest({ versionMode: "invalid" }), /Unsupported versionMode/);
  assert.throws(() => normalizeVersionRequest({ versionMode: "custom", saveAsVersion: "" }), /required/i);
});

test("fetchTenantArtifactVersion reads package artifacts and handles 404 or missing artifact", async () => {
  const mockDeployerFound = {
    async _request(cfg) {
      assert.equal(cfg.method, "GET");
      assert.match(cfg.url, /IntegrationPackages\('cpipackage'\)\/IntegrationDesigntimeArtifacts/);
      return {
        data: {
          d: {
            results: [
              { Id: "OtherFlow", Version: "9.0.0" },
              { Id: "Order_Flow", Version: "1.0.4" }
            ]
          }
        }
      };
    }
  };

  const found = await fetchTenantArtifactVersion(mockDeployerFound, {
    packageId: "cpipackage",
    artifactId: "Order_Flow"
  });
  assert.deepEqual(found, {
    exists: true,
    version: "1.0.4",
    nextAutoVersion: "1.0.5"
  });

  const missing = await fetchTenantArtifactVersion(mockDeployerFound, {
    packageId: "cpipackage",
    artifactId: "Brand_New_Flow"
  });
  assert.deepEqual(missing, {
    exists: false,
    version: null,
    nextAutoVersion: "1.0.0"
  });

  const mockDeployer404 = {
    async _request() {
      const err = new Error("Not found");
      err.response = { status: 404 };
      throw err;
    }
  };
  const notFoundPkg = await fetchTenantArtifactVersion(mockDeployer404, {
    packageId: "missing",
    artifactId: "Order_Flow"
  });
  assert.deepEqual(notFoundPkg, {
    exists: false,
    version: null,
    nextAutoVersion: "1.0.0"
  });
});

test("updated @david10ten/deployer keeps resolveCredentials, OAuth helpers, and saveArtifactAsVersion", () => {
  assert.equal(typeof resolveCredentials, "function");
  const deployer = new CpiDeployer({
    credentials: {
      clientId: "cid",
      clientSecret: "sec",
      tokenUrl: "https://auth.example.com/oauth/token",
      apiBaseUrl: "https://cpi.example.com"
    }
  });
  assert.equal(typeof deployer.getCredentials, "function");
  assert.equal(typeof deployer.getAccessToken, "function");
  assert.equal(typeof deployer.saveArtifactAsVersion, "function");
  assert.equal(deployer.getCredentials().clientId, "cid");
});
