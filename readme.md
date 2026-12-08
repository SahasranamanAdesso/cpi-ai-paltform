# CPI AI Platform (legacy)

SAP CAP (Node.js) service with the **iFlow Studio** SAPUI5 front end. A user describes an integration scenario in plain language; an AI model drafts an SAP Cloud Integration (CPI) iFlow, the platform compiles it to a deployable ZIP and can deploy it to a CPI tenant.

This branch connects to the CPI tenant with **OAuth2 client credentials** (from a *Process Integration Runtime* service key, plan `api`), either bound through `VCAP_SERVICES` or set as environment variables. For the destination-based variant, see the merged project.

## Architecture

| Component | Location | Role |
|---|---|---|
| iFlow Studio (UI) | `app/iflowstudio/` | SAPUI5 app: prompt, draft review, settings dialog, deployment panel |
| CPI service | `srv/cpiplatform-service.cds`, `srv/cpiplatform-service.js` | CAP service `CPIService` at `/cpi`: setup, AI drafting, compile, deploy |
| CPI tenant client | `srv/cpi-tenant.js` | Cloud Integration OData API (`/api/v1/...`) with an OAuth2 token from `axios` |
| Security material | `srv/security-material.js` | Extracts passwords from a generated flow and redacts them |
| Compiler | `@cpi-ai/compiler` | Builds the iFlow ZIP (`IFlow`, `compileToZip`) |
| Deployer | `@david10ten/deployer` (`CpiDeployer`) | Uploads and starts the artifact on the tenant |
| Approuter | `cpi-ai-platform-approuter/` | Login (XSUAA) and routing to the service and UI on BTP |
| Database | `db/` | HANA deployer container; no domain model yet |
| Deployment descriptors | `mta.yaml`, `xs-security.json` | Cloud Foundry MTA build and services (XSUAA, HANA, connectivity, HTML5 repo) |

### CPI credential resolution

`srv/cpi-tenant.js` resolves credentials in this order, the same as `cpi-ai-deployer`:

1. `VCAP_SERVICES` binding with instance name `cpi-ai-platform-api` or label `it-rt`.
2. Environment variables `CPI_CLIENT_ID`, `CPI_CLIENT_SECRET`, `CPI_TOKEN_URL`, `CPI_API_BASE_URL`.

Without either, CPI calls fail with a message that names both options. The token is cached until shortly before expiry.

### Request flow

1. **Setup**: `getSetupStatus` / `testSetup` / `saveSetup` manage AI Hub models and CPI settings. The connection test checks the token and that the package exists (`IntegrationPackages`).
2. **Draft**: `draftFlow(prompt, images)` asks the AI for a draft and the inputs it needs. Passwords are moved into a server-side secret store (30-minute TTL). The AI only sees redacted JSON.
3. **Complete**: `completeFlow(draft, inputs, draftId)` applies the selections and returns `{ fileName, zipBase64 }`.
4. **Deploy**: `deployFlow` compiles the flow, creates pending User Credentials on the tenant (reuse or overwrite as chosen), and uploads through `CpiDeployer`. `deploymentStatus` polls progress. `fixAndRedeploy` sends the SAP error back to the AI, regenerates and redeploys, up to 5 attempts per deployment.
5. **Inspect**: `listDeploymentErrors` lists artifacts in ERROR status on the tenant.

### AI models

Calls go to `<AI_HUB_URL>/chat/completions` with a Bearer key. The **primary** model is always tried first. If it fails, the **secondary** model (when configured) answers and the header shows the fallback reason.

### Image attachments

Users can attach up to 3 images (PNG, JPG, JPEG, WEBP, 3 MB each, 8 MB in total) to the scenario. They are sent with the text to `draftFlow` as `images` (a JSON list of `{ name, mediaType, data }`, base64). The server checks the type, size and the file's leading bytes. The images are not stored, and are not re-sent by `fixAndRedeploy`, which works from the generated JSON and the SAP error.

The selected model must accept image input. Vision support depends on the AI Hub and the model, and has not been verified against the live hub yet.

## Setup

Prerequisites: Node.js (verified with v24.22.2), npm, and network access to the AI Hub.

```bash
npm install
npx cds watch        # or: npm start
```

Open iFlow Studio and click the **gear icon** (top right). It also opens automatically when nothing is configured.

- **Primary model**: pick a model and enter its API key. Used for every request.
- **Secondary model** (optional): another model with its own key. Used when the primary fails.
- **CPI tenant** (optional, needed for Deploy): client ID, client secret, token URL and API base URL from the service key, plus the target package ID.

Click **Save**. Values are written to `.env` in the project root (git-ignored) and tested immediately. `.env` holds API keys and the CPI client secret: never commit it.

### On BTP

On Cloud Foundry the Settings dialog is read-only (`CAN_SAVE_SETUP` is false in production). Set the variables listed in `.env.example` as environment variables of the `cpi-ai-platform-srv` app, or bind an `it-rt` service instance (plan `api`).

## Configuration and environment variables

See `.env.example`.

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `AI_HUB_API_KEY` | Yes (primary) | none | Key for the primary model |
| `AI_HUB_URL` | No | `https://adesso-ai-hub.3asabc.de/v1` | Base URL of the primary model's API |
| `AI_HUB_MODEL` | No | `gemma-4-26b-sovereign` | Primary model name |
| `AI_HUB_SECONDARY_API_KEY` | No | none | Key for the fallback model. Empty disables fallback |
| `AI_HUB_SECONDARY_URL` | No | `https://adesso-ai-hub.3asabc.de/v1` | Base URL of the fallback model |
| `AI_HUB_SECONDARY_MODEL` | No | `claude-sonnet-4-6` | Fallback model name |
| `CPI_CLIENT_ID` | For CPI (no `it-rt` binding) | none | OAuth2 client ID of the service key |
| `CPI_CLIENT_SECRET` | For CPI (no `it-rt` binding) | none | OAuth2 client secret. Secret: keep out of git |
| `CPI_TOKEN_URL` | For CPI (no `it-rt` binding) | none | OAuth2 token endpoint |
| `CPI_API_BASE_URL` | For CPI (no `it-rt` binding) | none | CPI API host (base URL, without `/api/v1`) |
| `CPI_PACKAGE_ID` | No | `cpipackage` | Integration package that receives deployed flows |

## Key features

- **Multi-model AI** with a primary model, an optional secondary model, connection tests and a fallback indicator.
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
| `npm test` | Compiler smoke test, then `node --test test/security-material.test.js` |
| `npm run build` | Build the MTA archive (`mbt build`) |
| `npm run deploy` | Deploy `mta_archives/archive.mtar` to Cloud Foundry (`cf deploy`) |
| `npm run undeploy` | Remove the app and its services from Cloud Foundry |

`npm test` writes `output/CAPTestFlow.zip`. The `output/` folder is git-ignored and holds generated files only.

### Tests

| File | Covers |
|---|---|
| `test/security-material.test.js` | Password extraction and redaction, input validation, draft helpers |

The CPI tenant client (`srv/cpi-tenant.js`) has no offline tests in this branch. The merged project adds them.

## Repository notes

- Generated output (`output/`), dependencies (`node_modules/`), local secrets (`.env`) and build results (`gen/`, `mta_archives/`) are git-ignored.
- `package.json` pins `@david10ten/deployer` to the `work-branch` ref, and the compiler to `ad9b8ea`.

## Learn more

- CAP: <https://cap.cloud.sap>
- Deployer: <https://github.com/SahasranamanAdesso/cpi-ai-deployer>
