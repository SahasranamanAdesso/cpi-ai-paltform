"use strict";

// Read-only live API check: can the CPI destination (bpa-integration, or
// CPI_DESTINATION_NAME) read the deployed User Credentials of the tenant?
//
//   GET /api/v1/UserCredentials?$format=json
//
// Strictly read-only: no CSRF handshake, no POST/PUT/DELETE. Only Name, Kind
// and Description are printed. Passwords, client secrets and tokens are never
// read from the response, never printed, and error bodies are reduced to the
// OData error message. A 401/403/404 is reported as-is; nothing is retried or
// worked around.
//
// Needs a bound destination service (hybrid binding, see readme.md), so it is
// NOT part of the offline `npm test` run. Run it on its own:
//   npx cds bind --exec -- node --test test/cpi-user-credentials-read.test.js

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { executeHttpRequest } = require("@sap-cloud-sdk/http-client");
const tenant = require("../srv/cpi-tenant");

const ENDPOINT = "/api/v1/UserCredentials?$format=json";

/** Single line, bounded text for anything printed from a response. */
function sanitize(value, max = 200) {
  return String(value ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

/** OData v2 error message only; ignores any other part of the error body. */
function odataErrorMessage(error) {
  const data = error.response?.data;
  const message = data?.error?.message?.value ?? data?.error?.message;
  return typeof message === "string" ? sanitize(message) : "";
}

/** OData v2 JSON: collection in d.results, single entity in d. */
function parseUserCredentials(data) {
  if (!data || typeof data !== "object" || !("d" in data)) {
    return { ok: false, reason: "response is not OData v2 JSON (no \"d\" property)" };
  }
  const d = data.d;
  const raw = Array.isArray(d?.results) ? d.results : d && typeof d === "object" ? [d] : [];
  const credentials = raw
    .filter((e) => e && typeof e.Name === "string" && e.Name.length > 0)
    .map((e) => ({
      name: sanitize(e.Name),
      kind: sanitize(e.Kind),
      description: sanitize(e.Description)
    }));
  return { ok: true, credentials };
}

/** Maps an HTTP status to a plain-language reason for the report. */
function describeStatus(status, detail) {
  const suffix = detail ? ` Tenant message: ${detail}` : "";
  switch (status) {
    case 401:
      return "Authentication failed: the tenant rejected the destination's credentials." + suffix;
    case 403:
      return "Authorization failed: the CPI API identity of the destination lacks permission " +
        "to read security material (User Credentials). Not bypassed; grant the read role to that identity." + suffix;
    case 404:
      return "Not found: /api/v1/UserCredentials does not exist at the destination URL. " +
        "Check that the destination points at the CPI API host." + suffix;
    default:
      return `Unexpected HTTP error${status ? ` ${status}` : ""}.` + suffix;
  }
}

async function readUserCredentials() {
  const destinationName = tenant.resolveDestinationName();
  try {
    const response = await executeHttpRequest(
      { destinationName },
      { method: "GET", url: ENDPOINT, headers: { Accept: "application/json" }, timeout: 20000 }
    );
    const parsed = parseUserCredentials(response.data);
    return parsed.ok
      ? { destinationName, status: response.status, ok: true, credentials: parsed.credentials }
      : { destinationName, status: response.status, ok: false, reason: parsed.reason };
  } catch (error) {
    const status = error.response?.status ?? null;
    if (status === null) {
      // No HTTP response: destination lookup or token fetch failed before the call.
      return {
        destinationName,
        status: null,
        ok: false,
        reason: `Destination "${destinationName}" could not be used: ${sanitize(error.message)}`
      };
    }
    return {
      destinationName,
      status,
      ok: false,
      reason: describeStatus(status, odataErrorMessage(error))
    };
  }
}

test("bpa-integration destination reads CPI User Credentials (GET, read-only)", async () => {
  const result = await readUserCredentials();

  console.log("");
  console.log("CPI UserCredentials read-only check");
  console.log(`  Destination : ${result.destinationName}`);
  console.log(`  Endpoint    : GET ${ENDPOINT}`);
  console.log(`  HTTP status : ${result.status ?? "none"}`);
  console.log(`  Result      : ${result.ok ? "SUCCESS" : "FAILURE"}`);
  if (result.ok) {
    console.log(`  Credentials : ${result.credentials.length}`);
    for (const c of result.credentials) {
      console.log(`    - Name: ${c.name} | Kind: ${c.kind || "-"} | Description: ${c.description || "-"}`);
    }
  } else {
    console.log(`  Reason      : ${result.reason}`);
  }
  console.log("");

  assert.ok(result.ok, `HTTP ${result.status ?? "none"}: ${result.reason}`);
  assert.ok(Array.isArray(result.credentials));
});
