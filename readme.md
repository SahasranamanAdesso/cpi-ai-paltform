# CPI AI Platform (merged)

SAP CAP (Node.js) service with the **iFlow Studio** SAPUI5 front end. A user describes an integration scenario in plain language; an AI model drafts an SAP Cloud Integration (CPI) iFlow, the platform compiles it to a deployable ZIP and can deploy it to a CPI tenant.

This branch uses an **SAP BTP destination** for all CPI tenant calls (listing security material, creating User Credentials, deploying). The app never stores CPI client IDs or secrets itself.

## Architecture

| Component | Location | Role |
|---|---|---|
| iFlow Studio (UI) | `app/iflowstudio/` | SAPUI5 app: prompt, draft review, settings dialog, deployment panel |
| CPI service | `srv/cpiplatform-service.cds`, `srv/cpiplatform-service.js` | CAP service `CPIService` at `/cpi`: setup, AI drafting, compile, deploy |
| CPI tenant client | `srv/cpi-tenant.js` | Cloud Integration OData API (`/api/v1/...`) through the destination (`@sap-cloud-sdk/http-client`) |
| Security material | `srv/security-material.js` | Extracts passwords from a generated flow and redacts them |
| Compiler | `@cpi-ai/compiler` | Builds the iFlow ZIP (`IFlow`, `compileToZip`) |
| Deployer | `@david10ten/deployer` (`CpiDeployer`) | Uploads and starts the artifact on the tenant |
| Approuter | `cpi-ai-platform-approuter/` | Login (XSUAA) and routing to the service and UI on BTP |
| Database | `db/` | HANA deployer container; no domain model yet |
| Deployment descriptors | `mta.yaml`, `xs-security.json` | Cloud Foundry MTA build and services (XSUAA, HANA, connectivity, destination, HTML5 repo) |

### Request flow

1. **Setup**: `getSetupStatus` / `testSetup` / `saveSetup` manage AI Hub models and the CPI destination.
2. **Draft**: `draftFlow(prompt)` asks the AI for a flow draft and the inputs it needs. Passwords found in the draft are moved into a server-side secret store (`secretStore`, 30-minute TTL). Only redacted JSON is sent back to the AI.
3. **Complete**: `completeFlow(draft, inputs, draftId)` applies the user's selections and returns `{ fileName, zipBase64 }`.
4. **Deploy**: `deployFlow` compiles the flow, creates pending User Credentials on the tenant (reuse or overwrite as chosen), and uploads through `CpiDeployer`. `deploymentStatus` polls progress. `fixAndRedeploy` sends the SAP error back to the AI, regenerates the flow and redeploys, up to 5 attempts per deployment.
5. **Inspect**: `listDeploymentErrors` lists artifacts in ERROR status on the tenant, including ones not deployed from iFlow Studio.

### AI models

Calls go to `<AI_HUB_URL>/chat/completions` with a Bearer key. The **primary** model is always tried first. If it fails, the **secondary** model (when configured) answers and the header shows the fallback reason.

## Setup

Prerequisites: Node.js (verified with v24.22.2), npm, and network access to the AI Hub.

```bash
npm install
npx cds watch        # or: npm start
```

Open iFlow Studio and click the **gear icon** (top right). It also opens automatically when nothing is configured.

- **Primary model**: pick a model and enter its API key. Used for every request.
- **Secondary model** (optional): another model with its own key. Used when the primary fails.
- **CPI tenant** (optional, needed for Deploy): the name of the BTP destination and the target package ID.

Click **Save**. Values are written to `.env` in the project root (git-ignored) and tested immediately. `.env` holds API keys: never commit it.

### CPI destination

CPI calls use the destination named by `CPI_DESTINATION_NAME` (default `bpa-integration`). The destination must point at the *Process Integration Runtime* tenant and use OAuth2 Client Credentials. The client ID, secret and token URL live in the destination.

- **Cloud Foundry:** the app is bound to the Destination service (`cpi-ai-platform-destination` in `mta.yaml`). The destination must exist in that subaccount. The technical user needs read access to security material (listing) and write access (creating User Credentials).
- **Local development:** bind a Destination service instance that can see the destination, then start the app with the binding:

  ```bash
  cds bind destinations -2 cpi-dest-service --kind destination
  cds bind --exec -- cds watch
  ```

  The bind command was not exercised in this environment (no BTP subaccount was available); verify it against your subaccount.

Without a destination, the connection test and any CPI call fail with an error that names the destination.

## Configuration and environment variables

Set locally through the Settings dialog (written to `.env`), or on BTP as environment variables of the `cpi-ai-platform-srv` app. See `.env.example`.

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `AI_HUB_API_KEY` | Yes (primary) | none | Key for the primary model |
| `AI_HUB_URL` | No | `https://adesso-ai-hub.3asabc.de/v1` | Base URL of the primary model's OpenAI-compatible API |
| `AI_HUB_MODEL` | No | `gemma-4-26b-sovereign` | Primary model name |
| `AI_HUB_SECONDARY_API_KEY` | No | none | Key for the fallback model. Empty disables fallback |
| `AI_HUB_SECONDARY_URL` | No | `https://adesso-ai-hub.3asabc.de/v1` | Base URL of the fallback model |
| `AI_HUB_SECONDARY_MODEL` | No | `claude-sonnet-4-6` | Fallback model name |
| `CPI_DESTINATION_NAME` | No | `bpa-integration` | BTP destination for the CPI tenant |
| `CPI_PACKAGE_ID` | No | `cpipackage` | Integration package that receives deployed flows |
| `NODE_ENV` / CAP profile `production` | No | — | In production the Settings dialog is read-only; set values as environment variables |

Removed on this branch (compared with the legacy project): `CPI_CLIENT_ID`, `CPI_CLIENT_SECRET`, `CPI_TOKEN_URL`, `CPI_API_BASE_URL`. Remove them from `.env` and BTP app environments; they are no longer read.

## Key features

- **Multi-model AI** with a primary model, an optional secondary model, connection tests per slot and a fallback indicator.
- **Prompt-to-iFlow drafting**: the AI returns a draft and the inputs it needs. Up to 3 generation attempts per request.
- **Real security material**: the UI lists User Credentials, OAuth2 Client Credentials and Keystore aliases from the tenant, so the AI does not invent names.
- **Credential handling**: passwords extracted from a draft are kept server-side for 30 minutes (`draftId`). The draft and the AI feedback loop receive redacted JSON only.
- **Create or reuse credentials** on the tenant before upload; name clashes can be reused or overwritten.
- **Deploy and fix loop**: deployment status with phases, SAP error details, and *Fix & Redeploy* (max 5 attempts per deployment).
- **Download**: the compiled iFlow as a ZIP without deploying.

## Execution commands

| Command | What it does |
|---|---|
| `npm install` | Install dependencies (including the GitHub-hosted compiler and deployer) |
| `npx cds watch` / `npm start` | Run the CAP service locally with live reload |
| `npm run watch-iflowstudio` | Run `cds watch` and open iFlow Studio in the browser |
| `npm test` | Compiler smoke test, then `node --test` on `test/security-material.test.js` and `test/cpi-tenant.test.js` |
| `npm run build` | Build the MTA archive (`mbt build`) |
| `npm run deploy` | Deploy `mta_archives/archive.mtar` to Cloud Foundry (`cf deploy`) |
| `npm run undeploy` | Remove the app and its services from Cloud Foundry |

`npm test` writes `output/CAPTestFlow.zip`. The `output/` folder is git-ignored and holds generated files only.

### Tests

| File | Covers |
|---|---|
| `test/security-material.test.js` | Password extraction and redaction, input validation, draft helpers |
| `test/cpi-tenant.test.js` | Destination name resolution and default, missing-destination error, security-material listing, package check, error messages |
| `test/cpi-user-credentials-read.test.js` | **Live, read-only check** of `GET /api/v1/UserCredentials` through the destination. Needs a bound Destination service and a reachable tenant, so it is excluded from `npm test`. Run it with `npx cds bind --exec -- node --test test/cpi-user-credentials-read.test.js` |

Creating and updating User Credentials (CSRF handshake, cookies, PUT encoding, duplicate and error messages) is covered offline in `test/cpi-tenant.test.js`.

## Repository notes

- Generated output (`output/`), dependencies (`node_modules/`), local secrets (`.env`, `.cdsrc-private.json`) and build results (`gen/`, `mta_archives/`) are git-ignored.
- `package.json` pins `@david10ten/deployer` to commit `7fe1099`. The compiler is pinned to `ad9b8ea`.

## Learn more

- CAP: <https://cap.cloud.sap>
- Deployer: <https://github.com/SahasranamanAdesso/cpi-ai-deployer>
