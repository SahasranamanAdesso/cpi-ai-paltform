"use strict";

// CPI tenant module through the real SAP Cloud SDK, against a local mock
// tenant. The destination uses NoAuthentication because the OAuth2 token
// exchange is performed by the SAP BTP Destination Service and cannot run
// offline. Destination lookup, URLs, CSRF token and cookie handling, status
// codes and error mapping all go through the SDK unchanged.

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const tenant = require("../srv/cpi-tenant");

let server;
let base;
let requests;
let nextPostStatus;

before(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: raw });
      const url = req.url;

      if (req.method === "GET" && url.startsWith("/api/v1/UserCredentials") && req.headers["x-csrf-token"] === "Fetch") {
        res.writeHead(200, {
          "content-type": "application/json",
          "x-csrf-token": "CSRF-9",
          "set-cookie": ["JSESSIONID=sess9; Path=/; HttpOnly"]
        });
        return res.end('{"d":{"results":[]}}');
      }
      if (req.method === "GET" && url.startsWith("/api/v1/UserCredentials")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ d: { results: [
          { Name: "zeta", Description: "Z" },
          { Name: "alpha", Kind: "default" }
        ] } }));
      }
      if (req.method === "POST" && url.startsWith("/api/v1/UserCredentials")) {
        if (nextPostStatus) {
          const status = nextPostStatus;
          nextPostStatus = null;
          res.writeHead(status, { "content-type": "application/json" });
          return res.end(JSON.stringify({ error: { message: { value: "duplicate" } } }));
        }
        res.writeHead(201, { "content-type": "application/json" });
        return res.end("{}");
      }
      if (req.method === "PUT" && url.startsWith("/api/v1/UserCredentials")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end("{}");
      }
      if (req.method === "GET" && url.startsWith("/api/v1/IntegrationPackages('missing')")) {
        res.writeHead(404, { "content-type": "application/json" });
        return res.end("{}");
      }
      if (req.method === "GET" && url.startsWith("/api/v1/IntegrationPackages(")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end('{"d":{"Id":"pkg"}}');
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

beforeEach(() => {
  requests = [];
  nextPostStatus = null;
  process.env.destinations = JSON.stringify([
    { name: "bpa-integration", url: base, type: "HTTP", authentication: "NoAuthentication" }
  ]);
  delete process.env.CPI_DESTINATION_NAME;
});

test("destination name defaults to bpa-integration and can be overridden by CPI_DESTINATION_NAME", () => {
  assert.equal(tenant.DEFAULT_DESTINATION_NAME, "bpa-integration");
  assert.equal(tenant.resolveDestinationName(), "bpa-integration");
  assert.equal(tenant.isTenantConfigured(), true);

  process.env.CPI_DESTINATION_NAME = "  other-dest  ";
  assert.equal(tenant.resolveDestinationName(), "other-dest");
  delete process.env.CPI_DESTINATION_NAME;
});

test("a missing destination fails with an error that names it", async () => {
  process.env.CPI_DESTINATION_NAME = "does-not-exist";
  await assert.rejects(tenant.listSecurityMaterial("UserCredential"), /does-not-exist/);
  delete process.env.CPI_DESTINATION_NAME;
});

test("security material listing reads through the destination and sorts names", async () => {
  const items = await tenant.listSecurityMaterial("UserCredential");

  assert.deepEqual(items.map((i) => i.name), ["alpha", "zeta"]);
  const get = requests.find((r) => r.method === "GET");
  assert.equal(get.url, "/api/v1/UserCredentials");
  assert.equal(get.headers.accept, "application/json");
});

test("package check uses the destination and a relative URL", async () => {
  const response = await tenant.getIntegrationPackage("pkg");
  assert.equal(response.status, 200);
  assert.equal(requests.at(-1).url, "/api/v1/IntegrationPackages('pkg')");
});

test("a missing package surfaces as HTTP 404 on the error response", async () => {
  await assert.rejects(tenant.getIntegrationPackage("missing"), (error) => error.response?.status === 404);
});

test("creating a User Credential does the CSRF handshake and sends cookies as name=value pairs", async () => {
  await tenant.createUserCredential({ name: "SAP_Login", user: "svc", password: "s3cret-pw", description: "d" });

  const handshake = requests.find((r) => r.method === "GET");
  assert.equal(handshake.headers["x-csrf-token"], "Fetch");

  const post = requests.find((r) => r.method === "POST");
  assert.equal(post.url, "/api/v1/UserCredentials");
  assert.equal(post.headers["x-csrf-token"], "CSRF-9");
  assert.equal(post.headers.cookie, "JSESSIONID=sess9");
  assert.deepEqual(JSON.parse(post.body), {
    Name: "SAP_Login", Kind: "default", Description: "d", User: "svc", Password: "s3cret-pw", CompanyId: ""
  });
});

test("a duplicate create reports a readable message that never contains the password", async () => {
  nextPostStatus = 409;
  await assert.rejects(
    tenant.createUserCredential({ name: "SAP_Login", user: "svc", password: "s3cret-pw" }),
    (error) => {
      assert.match(error.message, /already exists/);
      assert.doesNotMatch(error.message, /s3cret-pw/);
      return true;
    }
  );
});

test("updating a User Credential uses PUT with the encoded name", async () => {
  await tenant.updateUserCredential({ name: "My Cred", user: "svc", password: "pw" });

  const put = requests.find((r) => r.method === "PUT");
  assert.equal(put.url, "/api/v1/UserCredentials('My%20Cred')");
  assert.equal(put.headers["x-csrf-token"], "CSRF-9");
});
