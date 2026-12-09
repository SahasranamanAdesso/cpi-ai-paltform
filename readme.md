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
| Compiler | `@cpi-ai/compiler` (`work`, `3046188`) | Builds the iFlow ZIP (`IFlow`, `compileToZip`) and rearranges it at build time (receivers above the process) |
| Deployer | `@david10ten/deployer` (`CpiDeployer`) | Uploads and starts the artifact on the tenant |
| Viewer | `srv/lib/iflow-viewer/` (read-only), `srv/generated-zip.js`, `app/iflowstudio/webapp/lib/iflow-viewer.js` | Read-only: returns the SVG, shape/edge snapshot and `.iflw` XML of the compiler ZIP, and renders it in iFlow Studio (zoom, pan, node details, XML tab). The platform never rearranges a ZIP |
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
3. **Complete**: `completeFlow(draft, inputs, draftId)` applies the selections and returns `{ fileName, zipBase64, preview, previewSvg, layoutArranged, layoutWarnings }`. `preview` is `{ name, svg, snapshot, xml }`, read from the compiler ZIP (which is passed through unchanged) and drives the viewer in iFlow Studio; `previewSvg` is kept for older clients. The UI shows the diagram for review; nothing is saved to the computer until the user presses **Download .zip**. `layoutArranged` is `false` when the compiler kept the generator layout for an .iflw (for example a loop in the flow); `layoutWarnings` says why.
4. **Deploy**: `deployFlow` compiles the flow, creates pending User Credentials on the tenant (reuse or overwrite as chosen), and uploads through `CpiDeployer`. `deploymentStatus` polls progress. `fixAndRedeploy` sends the SAP error back to the AI, regenerates and redeploys, up to 5 attempts per deployment.
5. **Inspect**: `listDeploymentErrors` lists artifacts in ERROR status on the tenant. `inspectFlow(fileName, content)` (base64 `.zip` or `.iflw`) is read-only: it returns the SVG, shape/edge snapshot and `.iflw` XML for each iFlow and changes nothing.

### AI models

Calls go to `<AI_HUB_URL>/chat/completions` with a Bearer key. The **primary** model is always tried first. If it fails, the **secondary** model (when configured) answers and the header shows the fallback reason.

### Image attachments

Users can attach up to 3 images (PNG, JPG, JPEG, WEBP, 3 MB each, 8 MB in total) to the scenario. They are sent with the text to `draftFlow` as `images` (a JSON list of `{ name, mediaType, data }`, base64). The server checks the type, size and the file's leading bytes. The images are not stored, and are not re-sent by `fixAndRedeploy`, which works from the generated JSON and the SAP error.

The selected model must accept image input. Vision support depends on the AI Hub and the model, and has not been verified against the live hub yet.

## How iFlow generation and viewing work

1. **Draft and complete.** `draftFlow` asks the AI for a flow draft. `completeFlow` builds the flow with `@cpi-ai/compiler` (`compileToZipWithReport`).
2. **The compiler arranges the diagram.** The compiler rearranges every `.iflw` (and the `.zip` that contains it) at build time. Receivers are placed above the Integration Process, and only `dc:Bounds` and `di:waypoint` values change; every other byte is kept. If the layout cannot be computed (for example, a routing loop), the compiler keeps the generator's layout for that `.iflw` and reports it as `skipped`. The UI then shows `layoutWarnings`.
3. **The platform only reads the ZIP.** `srv/generated-zip.js` passes the compiler's ZIP through unchanged. The read-only viewer in `srv/lib/iflow-viewer/` (`inspectZip`, `inspectFlowFile`, `inspectIflw`) builds the preview: SVG, a shape/edge snapshot and the `.iflw` XML. It never rearranges or writes a file.
4. **iFlow Studio shows it.** `<cpi-iflow-viewer>` (`app/iflowstudio/webapp/lib/iflow-viewer.js`) renders the SVG with zoom (buttons or Ctrl+wheel), drag to pan, node details on click, and an `.iflw` XML tab. Download and deploy use the same ZIP the user reviewed.

`inspectFlow(fileName, content)` exposes the same read-only inspection for any `.zip` or `.iflw` you send as base64. It changes nothing.

## Prerequisites

| Requirement | Notes |
|---|---|
| Node.js | v24.22.2 with npm 11.19.1 (the versions used to verify this branch) |
| Git with access to GitHub | `@cpi-ai/compiler`, `sap-integration-sdk` and `@david10ten/deployer` are installed from GitHub. The lockfile records them as `git+ssh://git@github.com/...`, so the machine needs a GitHub SSH key. Without one, tell git to use HTTPS: `git config --global url."https://github.com/".insteadOf "git@github.com:"` |
| C++ toolchain and Python | Only if `better-sqlite3` (the local dev database) has to compile from source |
| AI Hub API key | Needed for drafting and generation. Viewing a flow does not need it |
| Cloud Foundry CLI (`cf`) | Only for building and deploying to BTP. Log in with `cf login` first |

`mbt` (Multi-Target Application builder) is a dev dependency, so `npm ci` installs it.

## Install

```bash
git clone <repository-url>
cd cpi-ai-paltform
npm ci          # exact versions from package-lock.json (use npm install when changing dependencies)
```

No manual steps are needed. npm fetches the compiler from the `work` branch of `SahasranamanAdesso/cpi-ai-compiler` (commit `3046188`) and runs its install hook, which compiles it into `dist/` (including `dist/layout`). Both `@cpi-ai/compiler` and `sap-integration-sdk` point to that branch.

## Run locally

```bash
npm run watch-iflowstudio   # cds watch and open iFlow Studio in the browser
npx cds watch              # service only, default http://localhost:4004
```

- iFlow Studio: `http://localhost:4004/iflowstudio/index.html`. Use `PORT=<n>` (for example `PORT=4010 npm run watch-iflowstudio`) if 4004 is busy.
- Local runs use an in-memory SQLite database and mocked authentication. No XSUAA service is needed.
- Open the **gear icon** (top right) to set the AI models and, optionally, the CPI tenant. **Save** writes them to `.env` in the project root, which git ignores. You can also copy `.env.example` to `.env` and edit it by hand.

Setup, configuration and the variables are described in the sections below.

## Run the tests

```bash
npm test
```

The script checks the service file for syntax, runs the compiler smoke test (writes `output/CAPTestFlow.zip`), then runs the four test files. A passing run ends with `ℹ tests 30` and `ℹ fail 0`.

| File | Covers |
|---|---|
| `test/security-material.test.js` | Password extraction and redaction, input validation, draft helpers |
| `test/image-validation.test.js` | Image type, size and content checks for attachments |
| `test/generated-zip.test.js` | The compiler ZIP passes through unchanged; the preview is read from it; unreadable ZIPs give a warning |
| `test/iflow-viewer.test.js` | Compiled ZIPs arrive rearranged (receivers above the process); the viewer is read-only; no references to the removed viewer package remain |

The test files run one at a time (`--test-concurrency=1`). The compiler names its scratch folders with `Date.now()`, so parallel runs can collide. The CPI tenant client (`srv/cpi-tenant.js`) has no offline tests in this branch.

## Build and deploy to BTP

```bash
cf login -a <api-endpoint>      # target org and space
npm run build                   # rimraf resources mta_archives && mbt build --mtar archive
npm run deploy                  # cf deploy mta_archives/archive.mtar --retries 1
npm run undeploy                # removes the app and its services (cf undeploy ... --delete-services)
```

`mta.yaml` declares the services (XSUAA, HANA, connectivity, destination, HTML5 repo). In production the app uses XSUAA (`cds.requires["[production]"].auth`). The CPI credentials come from an `it-rt` service binding (plan `api`) or from environment variables of `cpi-ai-platform-srv`; the variables are listed in `.env.example`. In production the Settings dialog is read-only.

## Troubleshooting

- **`npm ci` fails with `Permission denied (publickey)`:** GitHub SSH access is missing. See Prerequisites.
- **Port already in use:** another `cds watch` is running. Stop it, or start with `PORT=<n>`.
- **Diagram shows a layout warning:** the compiler could not arrange one `.iflw` (for example, a routing loop), so it keeps the generator's layout. The `.zip` still contains the flow.

## Configuration and environment variables

See `.env.example`.

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `AI_HUB_API_KEY` | Yes (primary) | none | Key for the primary model |
| `AI_HUB_URL` | No | `https://adesso-ai-hub.3asabc.de/v1` | Base URL of the primary model's API |
| `AI_HUB_MODEL` | No | `qwen-3.6-35b-sovereign` | Primary sovereign model name |
| `AI_HUB_SECONDARY_API_KEY` | No | none | Key for the fallback sovereign model. Empty disables fallback |
| `AI_HUB_SECONDARY_URL` | No | `https://adesso-ai-hub.3asabc.de/v1` | Base URL of the fallback model |
| `AI_HUB_SECONDARY_MODEL` | No | `deepseek-v4-flash-sovereign` | Fallback sovereign model name |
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
- **Diagram preview**: the compiled, auto-arranged flow is shown in iFlow Studio (SVG with zoom, pan, node details and the `.iflw` XML). The viewer is read-only.

## Execution commands

| Command | What it does |
|---|---|
| `npm ci` | Clean install from `package-lock.json` (includes the GitHub compiler build) |
| `npm install` | Install and update `package-lock.json` after changing `package.json` |
| `npx cds watch` / `npm start` | Run the CAP service locally with live reload |
| `npm run watch-iflowstudio` | Run `cds watch` and open iFlow Studio in the browser |
| `npm test` | Syntax check, compiler smoke test, then the four test files (see Run the tests) |
| `npm run build` | Build the MTA archive (`mbt build --mtar archive`) into `mta_archives/` |
| `npm run deploy` | Deploy `mta_archives/archive.mtar` to Cloud Foundry (`cf deploy`) |
| `npm run undeploy` | Remove the app and its services from Cloud Foundry |

## Repository notes

- Generated output (`output/`), dependencies (`node_modules/`), local secrets (`.env`) and build results (`gen/`, `mta_archives/`) are git-ignored.
- `package.json` pins `@cpi-ai/compiler` and `sap-integration-sdk` to the `work` branch of the compiler repository (lockfile: `3046188`), and `@david10ten/deployer` to the `work-branch` ref.
- The read-only viewer is in `srv/lib/iflow-viewer/` (an adaptation of the cpi-ai-viewer project, which has no license file; check before redistributing).

## Learn more

- CAP: <https://cap.cloud.sap>
- Deployer: <https://github.com/SahasranamanAdesso/cpi-ai-deployer>
