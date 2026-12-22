@path: '/cpi'
// Base64 images travel in draftFlow; the default 100 kb limit would reject them
@cds.server.body_parser.limit: '12mb'
service CPIService {
     @(Core: {
        MediaType: 'application/zip',
        ContentDisposition.Filename: 'flow.zip'
    })
    type FlowZip : LargeBinary;

    // --------------------------------------------------------
    // AI Hub settings (Settings dialog in iFlow Studio)
    // --------------------------------------------------------

    type ModelSlotStatus {
        configured : Boolean;
        url        : String;
        model      : String;
        keyHint    : String;   // masked key, never the full key
    }

    type CpiStatus {
        configured : Boolean;
        clientId   : String;
        secretHint : String;   // masked, never the full secret
        tokenUrl   : String;
        apiBaseUrl : String;
        packageId  : String;
    }

    type CpiInput {
        clientId     : String;
        clientSecret : String;  // empty = keep the current secret
        tokenUrl     : String;
        apiBaseUrl   : String;
        packageId    : String;
    }

    type SetupTestResult {
        slot    : String;
        ok      : Boolean;
        message : String;
    }

    type SetupStatus {
        configured         : Boolean;  // at least one model has a key
        canSave            : Boolean;  // false in production
        envFile            : String;
        models             : array of String;
        primary            : ModelSlotStatus;
        secondary          : ModelSlotStatus;
        cpi                : CpiStatus;
        lastModel          : String;   // model that answered last
        lastSlot           : String;
        lastAt             : String;
        lastFallbackReason : String;
        tests              : array of SetupTestResult;
    }

    type ModelSlotInput {
        apiKey : String;   // empty = keep the current key
        url    : String;
        model  : String;
        clear  : Boolean;  // remove this slot
    }

    function getSetupStatus() returns SetupStatus;

    action testSetup(
        slot   : String,   // primary | secondary | cpi
        apiKey : String,
        url    : String,
        model  : String,
        cpi    : CpiInput
    ) returns SetupTestResult;

    action saveSetup(
        primary   : ModelSlotInput,
        secondary : ModelSlotInput,
        cpi       : CpiInput
    ) returns SetupStatus;

    // --------------------------------------------------------
    // CPI deployment (@david10ten/deployer)
    // --------------------------------------------------------

    type Deployment {
        deploymentId : String;
        artifactId   : String;
        artifactName : String;
        packageId    : String;
        version      : String;
        versionMode  : String;
        pushOnly     : Boolean;
        status       : String;   // RUNNING | SAVED | STARTED | ERROR | TIMEOUT | FAILED
        phase        : String;   // human readable progress
        attempt      : Integer;
        maxAttempts  : Integer;
        canFix       : Boolean;
        error        : LargeString;
        errorDetail  : LargeString;
        updatedAt    : String;
    }

    // flowJson = compilerJson returned by completeFlow; when given, that
    // exact flow is deployed and the AI is not called again.
    //
    // draftId     = from draftFlow when the prompt defined new credentials;
    //               they are created on the tenant just before the upload.
    // resolutions = JSON { "<credentialName>": "reuse" | "overwrite" } for
    //               names that already exist on the tenant.
    // versionMode = active | auto | custom
    // saveAsVersion = explicit version string when versionMode='custom'
    // pushOnly    = when true, pushes/versions into CPI Design without runtime deploy
    // artifactName = optional target flow/artifact name override
    action deployFlow(
        prompt        : LargeString,
        packageId     : String,
        flowJson      : LargeString,
        draftId       : String,
        resolutions   : String,
        versionMode   : String,
        saveAsVersion : String,
        pushOnly      : Boolean,
        artifactName  : String,
        rawZipBase64  : LargeString
    ) returns Deployment;

    function getTenantArtifactVersion(
        flowName  : String,
        packageId : String
    ) returns String;

    action fixAndRedeploy(
        deploymentId : String
    ) returns Deployment;

    function deploymentStatus(
        deploymentId : String
    ) returns Deployment;

    function listDeploymentErrors() returns array of {
        artifactId   : String;
        artifactName : String;
        deployedBy   : String;
        deployedOn   : String;
        error        : LargeString;
    };

    action translatePrompt(
        prompt : String
    ) returns String;

    action compileFlow(
        prompt : String
    ) returns String;

    // Prompt -> AI draft + environment inputs to select (JSON string)
    // images = optional JSON list of { name, mediaType, data (base64) }
    // currentFlowJson = optional existing compiler JSON to refine iteratively
    // currentIflwXml  = optional BPMN XML on screen when refining a read-only imported flow
    action draftFlow(
        prompt          : String,
        images          : LargeString,
        currentFlowJson : LargeString,
        currentIflwXml  : LargeString,
        currentFlowName : String
    ) returns String;

    // Compiler component/adapter schemas for the interactive diagram editor
    function getEditorCapabilities() returns String;

    // Real security material names from the CPI tenant (JSON string)
    function listSecurityMaterial(
        kind : String
    ) returns String;

    // Approved draft + selections -> { fileName, zipBase64 } (JSON string)
    // draftId = the id draftFlow returned when the prompt defined credentials
    // (the passwords stay on the server, never in this call).
    action completeFlow(
        draft   : LargeString,
        inputs  : LargeString,
        draftId : String
    ) returns String;

    // Read-only: any .iflw or .zip (content = base64) -> JSON string with
    // { kind, fileName, iflowCount, iflows: [{ path, name, snapshot, svg, xml }] }
    action inspectFlow(
        fileName : String,
        content  : LargeString
    ) returns String;

    // Import & Reverse-Parse existing iFlows (local ZIP/.iflw or pulled from CPI)
    function listPackageArtifacts(
        packageId : String
    ) returns String;

    action importFlowFromZip(
        fileName      : String,
        contentBase64 : LargeString,
        autoArrange   : Boolean
    ) returns String;

    action importFlowFromCpi(
        packageId   : String,
        artifactId  : String,
        version     : String,
        autoArrange : Boolean
    ) returns String;

    function downloadFlow(
        prompt : String
    ) returns FlowZip;
}
