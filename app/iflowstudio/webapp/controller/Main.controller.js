sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/m/Dialog",
    "sap/m/Button",
    "sap/m/Label",
    "sap/m/Input",
    "sap/m/TextArea",
    "sap/m/CheckBox",
    "sap/m/Switch",
    "sap/m/ComboBox",
    "sap/m/MessageStrip",
    "sap/m/RadioButton",
    "sap/m/RadioButtonGroup",
    "sap/m/SegmentedButton",
    "sap/m/SegmentedButtonItem",
    "sap/m/VBox",
    "sap/m/HBox",
    "sap/m/Title",
    "sap/m/Text",
    "sap/m/Image",
    "sap/ui/core/ListItem",
    "sap/ui/unified/FileUploader",
    // Registers the <cpi-iflow-viewer> element used for the flow preview
    "iflowstudio/lib/iflow-viewer"
], function (
    Controller,
    JSONModel,
    MessageToast,
    MessageBox,
    Dialog,
    Button,
    Label,
    Input,
    TextArea,
    CheckBox,
    Switch,
    ComboBox,
    MessageStrip,
    RadioButton,
    RadioButtonGroup,
    SegmentedButton,
    SegmentedButtonItem,
    VBox,
    HBox,
    Title,
    Text,
    Image,
    ListItem,
    FileUploader,
    IflowViewer
) {
    "use strict";

    /** RequiredInput kinds that are picked from the tenant's security material. */
    // Image limits; the server checks them again (srv/image-validation.js)
    const IMAGE_RULES = {
        maxCount: 3,
        maxFileBytes: 3 * 1024 * 1024,
        maxTotalBytes: 8 * 1024 * 1024,
        typeByExtension: { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" }
    };

    const SECURITY_KINDS = {
        UserCredential: "User Credentials",
        OAuth2ClientCredential: "OAuth2 Client Credentials",
        KeystoreAlias: "Keystore entry"
    };

    const PLACEHOLDERS = {
        Url: "https://...",
        Host: "host:port",
        Text: ""
    };

    const RESOURCE_TYPES = ["groovy", "xslt", "xsd", "mapping"];

    return Controller.extend("iflowstudio.controller.Main", {

        onInit: function () {
            this._serviceUrl = "/cpi";
            this._undoStack = [];
            this._oNodeMap = {};
            this._oEditorSchema = null;
            this._oWorkingFlowJson = null;
            this._oActiveTarget = null;
            this._bViewerEventsBound = false;

            this.getView().setModel(
                new JSONModel({
                    configured: true,
                    canSave: true,
                    models: [],
                    primary: {},
                    secondary: {},
                    cpi: {}
                }),
                "setup"
            );

            this.getView().setModel(
                new JSONModel({ tenantErrors: [] }),
                "deploy"
            );

            this.getView().setModel(
                new JSONModel({
                    scenario: "",
                    promptMode: "refine",
                    activeTab: "diagram",
                    zoomPercent: 100,
                    previewXml: "",
                    generating: false,
                    generated: false,
                    readonlyImport: false,
                    dirty: false,
                    canUndo: false,
                    flowName: "",
                    generatedAt: "",
                    previewHtml: "",
                    generatedMessage: "",
                    generatedMessageType: "Success",
                    images: []
                }),
                "view"
            );

            this.getView().setModel(
                new JSONModel({
                    visible: false,
                    title: "",
                    badge: "",
                    activeSubTab: "parameters",
                    showAdapterTab: false,
                    externalizedCount: 0,
                    canDelete: false,
                    canAddAfter: false,
                    error: "",
                    dirty: false,
                    applying: false,
                    selectedBpmnId: ""
                }),
                "inspector"
            );

            this._loadSetupStatus(true);
            this._ensureEditorSchema().catch(() => {});
        },

        onAfterRendering: function () {
            if (this._bViewerEventsBound) {
                return;
            }
            const oViewDom = this.getView()?.getDomRef();
            if (!oViewDom) {
                return;
            }
            this._oViewerEventRoot = oViewDom;
            this._fnOnNodeSelect = (oEvent) => {
                const sBpmnId = oEvent.detail?.bpmnId || null;
                this._onDiagramNodeSelect(sBpmnId);
            };
            this._fnOnNodeEdit = (oEvent) => {
                const sBpmnId = oEvent.detail?.bpmnId || null;
                this._onDiagramNodeSelect(sBpmnId);
            };
            this._fnOnZoomChange = (oEvent) => {
                const iZoom = oEvent.detail?.zoomPercent;
                if (iZoom) {
                    this.getView().getModel("view").setProperty("/zoomPercent", iZoom);
                }
            };
            oViewDom.addEventListener("node-select", this._fnOnNodeSelect);
            oViewDom.addEventListener("node-edit", this._fnOnNodeEdit);
            oViewDom.addEventListener("zoom-change", this._fnOnZoomChange);
            this._bViewerEventsBound = true;
        },

        onExit: function () {
            if (this._oViewerEventRoot && this._bViewerEventsBound) {
                this._oViewerEventRoot.removeEventListener("node-select", this._fnOnNodeSelect);
                this._oViewerEventRoot.removeEventListener("node-edit", this._fnOnNodeEdit);
                this._oViewerEventRoot.removeEventListener("zoom-change", this._fnOnZoomChange);
            }
            this._oViewerEventRoot = null;
            this._bViewerEventsBound = false;
        },

        // Workspace Tab & Zoom Actions
        onShowDiagramTab: function () {
            this.getView().getModel("view").setProperty("/activeTab", "diagram");
        },

        onShowXmlTab: function () {
            this.getView().getModel("view").setProperty("/activeTab", "xml");
        },

        onShowDeployTab: function () {
            this.getView().getModel("view").setProperty("/activeTab", "deploy");
        },

        onZoomIn: function () {
            IflowViewer.zoomIn();
        },

        onZoomOut: function () {
            IflowViewer.zoomOut();
        },

        onZoomReset: function () {
            IflowViewer.resetZoom();
        },

        onTriggerImageUpload: function () {
            const oInput = this.byId("imageUploader")?.getDomRef()?.querySelector("input[type=file]");
            if (oInput) {
                oInput.click();
            }
        },

        onCopyXml: async function () {
            const sXml = this.getView().getModel("view").getProperty("/previewXml");
            if (!sXml) {
                return;
            }
            try {
                await navigator.clipboard.writeText(sXml);
                MessageToast.show(".iflw XML copied to clipboard.");
            } catch {
                MessageToast.show("Copy failed — select and copy from the XML box.");
            }
        },

        // ====================================================
        // AI HUB SETTINGS
        // ====================================================

        _callService: async function (sPath, oOptions) {

            const response = await fetch(
                `${this._serviceUrl}/${sPath}`,
                Object.assign(
                    { headers: { "Accept": "application/json" } },
                    oOptions
                )
            );

            const oBody =
                await response.json().catch(() => ({}));

            if (!response.ok) {
                throw new Error(
                    oBody?.error?.message ||
                    `HTTP ${response.status}`
                );
            }

            return oBody;
        },

        _postService: function (sAction, oData) {

            return this._callService(sAction, {
                method: "POST",
                headers: {
                    "Accept": "application/json",
                    "Content-Type": "application/json"
                },
                body: JSON.stringify(oData)
            });
        },

        _setupModel: function () {
            return this.getView().getModel("setup");
        },

        _slotStatus: function (oSlot, oTest) {

            if (oTest) {
                return oTest.ok
                    ? { statusText: "Connected", statusState: "Success", statusIcon: "sap-icon://status-positive" }
                    : { statusText: "Failed", statusState: "Error", statusIcon: "sap-icon://status-negative" };
            }

            return oSlot.configured
                ? { statusText: "Saved", statusState: "Information", statusIcon: "sap-icon://save" }
                : { statusText: "Not configured", statusState: "None", statusIcon: "sap-icon://less" };
        },

        // Copies the server status into the model; aTests are the
        // connection results returned by saveSetup
        _applySetupStatus: function (oStatus, aTests) {

            const oModel = this._setupModel();
            const oData = oModel.getData();

            ["primary", "secondary"].forEach((sSlot) => {

                const oTest =
                    (aTests || []).find((t) => t.slot === sSlot);

                oData[sSlot] = Object.assign(
                    {},
                    oStatus[sSlot],
                    this._slotStatus(oStatus[sSlot], oTest),
                    {
                        apiKey: "",
                        clear: false,
                        apiKeyState: "None",
                        message: oTest ? oTest.message : "",
                        messageType: oTest ? (oTest.ok ? "Success" : "Error") : "None"
                    }
                );
            });

            const oCpiTest =
                (aTests || []).find((t) => t.slot === "cpi");

            oData.cpi = Object.assign(
                {},
                oStatus.cpi,
                this._slotStatus(oStatus.cpi || {}, oCpiTest),
                {
                    clientSecret: "",
                    message: oCpiTest ? oCpiTest.message : "",
                    messageType: oCpiTest ? (oCpiTest.ok ? "Success" : "Error") : "None"
                }
            );

            ["configured", "canSave", "envFile", "models",
                "lastModel", "lastSlot", "lastFallbackReason"]
                .forEach((k) => { oData[k] = oStatus[k]; });

            this._updateHeaderStatus(oData, aTests);

            oModel.refresh(true);
        },

        _updateHeaderStatus: function (oData, aTests) {

            const oPrimaryTest =
                (aTests || []).find((t) => t.slot === "primary");
            const oSecondaryTest =
                (aTests || []).find((t) => t.slot === "secondary");

            let sText, sState, sIcon;

            if (!oData.configured) {
                sText = "AI Hub not configured";
                sState = "Warning";
                sIcon = "sap-icon://alert";
            } else if (oData.lastSlot === "secondary") {
                sText = `Using fallback: ${oData.lastModel}`;
                sState = "Warning";
                sIcon = "sap-icon://switch-views";
            } else if (oPrimaryTest && !oPrimaryTest.ok) {
                sText = oSecondaryTest && oSecondaryTest.ok
                    ? `Primary failed, fallback ready: ${oData.secondary.model}`
                    : "AI Hub connection failed";
                sState = oSecondaryTest && oSecondaryTest.ok ? "Warning" : "Error";
                sIcon = "sap-icon://status-negative";
            } else {
                sText = `Ready: ${oData.lastModel || oData.primary.model}`;
                sState = "Success";
                sIcon = "sap-icon://status-positive";
            }

            oData.headerText = sText;
            oData.headerState = sState;
            oData.headerIcon = sIcon;
        },

        _loadSetupStatus: async function (bOpenIfMissing) {

            try {

                const oStatus =
                    await this._callService("getSetupStatus()");

                this._applySetupStatus(oStatus);

                if (bOpenIfMissing && !oStatus.configured) {
                    this.onOpenSetup();
                }

            } catch (error) {

                console.error(
                    "Could not load AI Hub settings:",
                    error
                );

                const oModel = this._setupModel();
                oModel.setProperty("/headerText", "Backend not reachable");
                oModel.setProperty("/headerState", "Error");
                oModel.setProperty("/headerIcon", "sap-icon://disconnected");
            }
        },

        _slotInput: function (sSlot) {

            const o =
                this._setupModel().getProperty(`/${sSlot}`) || {};

            return {
                apiKey: (o.apiKey || "").trim(),
                url: (o.url || "").trim(),
                model: (o.model || "").trim(),
                clear: !!o.clear
            };
        },

        _cpiInput: function () {

            const o =
                this._setupModel().getProperty("/cpi") || {};

            const trim = (v) => (v || "").trim();

            return {
                clientId: trim(o.clientId),
                clientSecret: trim(o.clientSecret),
                tokenUrl: trim(o.tokenUrl),
                apiBaseUrl: trim(o.apiBaseUrl),
                packageId: trim(o.packageId)
            };
        },

        // ====================================================
        // DEPLOYMENT
        // ====================================================

        _deployModel: function () {
            return this.getView().getModel("deploy");
        },

        _deployStatusUi: function (sStatus) {

            switch (sStatus) {
                case "RUNNING":
                    return { statusText: "Deploying", statusState: "Information", statusIcon: "sap-icon://synchronize" };
                case "SAVED":
                    return { statusText: "Saved in Design", statusState: "Success", statusIcon: "sap-icon://save" };
                case "STARTED":
                    return { statusText: "Deployed", statusState: "Success", statusIcon: "sap-icon://status-positive" };
                case "TIMEOUT":
                    return { statusText: "Timed out", statusState: "Warning", statusIcon: "sap-icon://lateness" };
                default:
                    return { statusText: "Failed", statusState: "Error", statusIcon: "sap-icon://status-negative" };
            }
        },

        _applyDeployment: function (oDeployment) {

            const oModel = this._deployModel();

            Object.assign(
                oModel.getData(),
                oDeployment,
                this._deployStatusUi(oDeployment.status)
            );

            oModel.refresh(true);

            if (oDeployment.status === "RUNNING") {
                this._scheduleDeployPoll();
                return;
            }

            // Header shows which AI model produced the flow
            this._loadSetupStatus(false);

            if (oDeployment.status === "SAVED") {
                MessageToast.show(`"${oDeployment.artifactId}" updated in CPI Design.`);
            } else if (oDeployment.status === "STARTED") {
                MessageToast.show(`"${oDeployment.artifactId}" deployed successfully.`);
            }
        },

        _scheduleDeployPoll: function () {

            clearTimeout(this._deployPollTimer);

            this._deployPollTimer = setTimeout(async () => {

                const sId =
                    this._deployModel().getProperty("/deploymentId");

                try {
                    this._applyDeployment(
                        await this._callService(
                            `deploymentStatus(deploymentId='${encodeURIComponent(sId)}')`
                        )
                    );
                } catch (error) {
                    // A cds watch restart (e.g. after saving settings)
                    // loses in-memory deployments
                    this._applyDeployment(Object.assign(
                        this._deployModel().getData(),
                        {
                            status: "FAILED",
                            canFix: false,
                            phase: "Lost track of the deployment.",
                            error: error.message
                        }
                    ));
                }
            }, 3000);
        },

        onPushToCpi: async function () {
            await this._startCpiPublish({ pushOnly: true });
        },

        onDeploy: async function () {
            await this._startCpiPublish({ pushOnly: false });
        },

        _startCpiPublish: async function ({ pushOnly }) {

            if (this.getView().getModel("inspector").getProperty("/dirty")) {
                MessageBox.warning("You have unsaved edits in the inspector drawer. Click 'Save Changes' or 'Reset to Default' first.");
                return;
            }

            const sPrompt =
                this.byId("scenarioInput").getValue().trim();

            if (!sPrompt && !this._oGenerated) {
                MessageBox.warning("Please describe or generate an integration scenario first.");
                return;
            }

            const oSetup = this._setupModel().getData();

            if (!oSetup.configured || !(oSetup.cpi && oSetup.cpi.configured)) {

                MessageBox.information(
                    !oSetup.configured
                        ? "Please configure an AI model first."
                        : "Please enter your CPI tenant details first. They are needed to connect to CPI.",
                    { onClose: () => this.onOpenSetup() }
                );
                return;
            }

            try {

                const oGenerated = this._currentGenerated();

                if (!oGenerated) {
                    if (pushOnly) {
                        MessageBox.warning("Generate or update an integration flow first before pushing to CPI.");
                        return;
                    }
                    // Nothing approved for this scenario yet: review it first, so
                    // credentials and endpoints are decided before anything is deployed
                    MessageToast.show("No generated flow for this scenario yet. Generating it for review first.");
                    await this._reviewAndDeploy(sPrompt);
                    return;
                }

                this._openCpiPublishDialog({
                    generated: oGenerated,
                    setup: oSetup,
                    prompt: sPrompt,
                    pushOnly: Boolean(pushOnly)
                });

            } catch (error) {
                MessageBox.error(error.message);
            }
        },

        _openCpiPublishDialog: function ({ generated: oGenerated, setup: oSetup, prompt: sPrompt, pushOnly }) {
            const oFlow = JSON.parse(oGenerated.flowJson || "{}");
            const sInitialName = oFlow.name || this.getView().getModel("view").getProperty("/flowName") || "IntegrationFlow";
            const sPackageId = oSetup.cpi?.packageId || "cpipackage";

            const oChoiceModel = new JSONModel({
                flowName: sInitialName,
                modeIndex: 0, // 0 = auto, 1 = active, 2 = custom
                versionMode: "auto",
                customVersion: "1.0.0",
                statusText: "Checking existing version on CPI tenant...",
                statusType: "Information",
                checking: true
            });

            let iLookupSeq = 0;
            let oLookupTimer = null;

            const refreshVersionInfo = (sNameToCheck) => {
                const sClean = (sNameToCheck || "").trim();
                const iSeq = ++iLookupSeq;
                if (!sClean) {
                    oChoiceModel.setProperty("/statusType", "Warning");
                    oChoiceModel.setProperty("/statusText", "Enter a valid integration flow name.");
                    return;
                }
                oChoiceModel.setProperty("/checking", true);
                oChoiceModel.setProperty("/statusType", "Information");
                oChoiceModel.setProperty("/statusText", `Checking "${sClean}" in package "${sPackageId}"...`);
                this._callFunction("getTenantArtifactVersion", {
                    flowName: sClean,
                    packageId: sPackageId
                }).then((oInfo) => {
                    if (iSeq !== iLookupSeq) {
                        return;
                    }
                    oChoiceModel.setProperty("/checking", false);
                    if (oInfo.exists) {
                        const sCurr = oInfo.version || "Active";
                        const sNext = oInfo.nextAutoVersion || "1.0.0";
                        oChoiceModel.setProperty("/customVersion", sNext);
                        oChoiceModel.setProperty("/statusType", "Information");
                        oChoiceModel.setProperty(
                            "/statusText",
                            `Existing artifact "${oInfo.artifactId}" found (current version: ${sCurr}). Auto-increment will save as ${sNext}.`
                        );
                    } else {
                        oChoiceModel.setProperty("/customVersion", "1.0.0");
                        oChoiceModel.setProperty("/statusType", "Success");
                        oChoiceModel.setProperty(
                            "/statusText",
                            `"${oInfo.artifactId}" is new in package "${sPackageId}". Initial version will save as 1.0.0.`
                        );
                    }
                }).catch((err) => {
                    if (iSeq !== iLookupSeq) {
                        return;
                    }
                    oChoiceModel.setProperty("/checking", false);
                    oChoiceModel.setProperty("/statusType", "Warning");
                    oChoiceModel.setProperty(
                        "/statusText",
                        `Could not pre-check tenant version (${err.message}).`
                    );
                });
            };

            const oNameInput = new Input({
                width: "100%",
                value: "{/flowName}",
                placeholder: "e.g. Customer_Order_Sync",
                liveChange: (e) => {
                    const sVal = e.getParameter("value");
                    clearTimeout(oLookupTimer);
                    oLookupTimer = setTimeout(() => refreshVersionInfo(sVal), 350);
                }
            }).addStyleClass("sapUiSmallMarginBottom");

            const oStatusStrip = new MessageStrip({
                text: "{/statusText}",
                type: "{/statusType}",
                showIcon: true
            }).addStyleClass("sapUiSmallMarginBottom");

            const oVersionInput = new Input({
                width: "100%",
                value: "{/customVersion}",
                placeholder: "e.g. 1.0.0",
                visible: "{= ${/versionMode} === 'custom' }"
            }).addStyleClass("sapUiTinyMarginTop");

            const oModeGroup = new RadioButtonGroup({
                selectedIndex: "{/modeIndex}",
                select: (oEvent) => {
                    const iIdx = oEvent.getParameter("selectedIndex");
                    const aModes = ["auto", "active", "custom"];
                    oChoiceModel.setProperty("/versionMode", aModes[iIdx] || "auto");
                },
                buttons: [
                    new RadioButton({ text: "Save as new version (Auto-increment on CPI)" }),
                    new RadioButton({ text: "Overwrite Active draft (no version snapshot)" }),
                    new RadioButton({ text: "Save as specific version" })
                ]
            });

            const oBox = new VBox();
            oBox.addItem(new Text({
                text: pushOnly
                    ? `Package "${sPackageId}" · Uploads to CPI Design only (does not deploy to runtime).`
                    : `Package "${sPackageId}" · Uploads, versions, and deploys to CPI runtime.`
            }).addStyleClass("sapUiSmallMarginBottom"));
            oBox.addItem(new Label({ text: "Integration Flow Name", required: true }));
            oBox.addItem(oNameInput);
            oBox.addItem(oStatusStrip);
            oBox.addItem(new Label({ text: "Version", design: "Bold" }));
            oBox.addItem(oModeGroup);
            oBox.addItem(oVersionInput);

            const oDialog = new Dialog({
                title: pushOnly ? "Update CPI Design" : "Deploy to SAP CPI",
                contentWidth: "31rem",
                content: [oBox],
                beginButton: new Button({
                    text: pushOnly ? "Push to CPI" : "Deploy Now",
                    type: "Emphasized",
                    press: async () => {
                        const sChosenName = (oChoiceModel.getProperty("/flowName") || "").trim();
                        if (!/^[A-Za-z_][A-Za-z0-9 _.-]*$/.test(sChosenName) || sChosenName.endsWith(".")) {
                            MessageBox.error("Name must start with a letter or '_', use letters, digits, spaces, '_', '.', '-', and not end with '.'.");
                            return;
                        }
                        const sMode = oChoiceModel.getProperty("/versionMode");
                        const sCustom = (oChoiceModel.getProperty("/customVersion") || "").trim();
                        if (sMode === "custom" && !sCustom) {
                            MessageToast.show("Enter a version number such as 1.0.0.");
                            return;
                        }

                        oDialog.setBusy(true);
                        try {
                            if (!oGenerated.rawZipBase64 && sChosenName !== oFlow.name) {
                                oFlow.name = sChosenName;
                                oGenerated.flowJson = JSON.stringify(oFlow);
                                if (this._oWorkingFlowJson) {
                                    this._oWorkingFlowJson.name = sChosenName;
                                }
                                this.getView().getModel("view").setProperty("/flowName", sChosenName);
                            }

                            this._applyDeployment(
                                await this._postService("deployFlow", {
                                    prompt: sPrompt || oGenerated.prompt || oGenerated.fileName,
                                    packageId: oSetup.cpi.packageId || null,
                                    flowJson: oGenerated.rawZipBase64 ? null : oGenerated.flowJson,
                                    rawZipBase64: oGenerated.rawZipBase64 || null,
                                    draftId: oGenerated.draftId,
                                    resolutions: oGenerated.resolutions,
                                    versionMode: sMode,
                                    saveAsVersion: sMode === "custom" ? sCustom : null,
                                    pushOnly: Boolean(pushOnly),
                                    artifactName: sChosenName
                                })
                            );
                            this.getView().getModel("view").setProperty("/activeTab", "deploy");
                            oDialog.close();
                        } catch (error) {
                            MessageBox.error(error.message);
                        } finally {
                            oDialog.setBusy(false);
                        }
                    }
                }),
                endButton: new Button({
                    text: "Cancel",
                    press: () => oDialog.close()
                }),
                afterClose: () => {
                    clearTimeout(oLookupTimer);
                    oDialog.destroy();
                }
            });

            oDialog.addStyleClass("sapUiContentPadding");
            oDialog.setModel(oChoiceModel);
            this.getView().addDependent(oDialog);
            oDialog.open();
            refreshVersionInfo(sInitialName);
        },

        onFixAndRedeploy: async function () {

            try {

                this._applyDeployment(
                    await this._postService("fixAndRedeploy", {
                        deploymentId: this._deployModel().getProperty("/deploymentId")
                    })
                );

                this.getView().getModel("view").setProperty("/activeTab", "deploy");
                MessageToast.show("Sending the SAP error to the AI and redeploying...");

            } catch (error) {
                MessageBox.error(error.message);
            }
        },

        onTenantErrorsExpand: function (oEvent) {

            if (
                oEvent.getParameter("expand") &&
                !this._deployModel().getProperty("/tenantErrorsLoaded")
            ) {
                this.onLoadTenantErrors();
            }
        },

        onLoadTenantErrors: async function () {

            const oModel = this._deployModel();

            oModel.setProperty("/loadingErrors", true);
            oModel.setProperty("/tenantErrorsMessage", "");

            try {

                const oResult =
                    await this._callService("listDeploymentErrors()");

                const aErrors = oResult.value || [];

                oModel.setProperty("/tenantErrors", aErrors);

                if (!aErrors.length) {
                    oModel.setProperty("/tenantErrorsMessageType", "Success");
                    oModel.setProperty("/tenantErrorsMessage", "No flows in ERROR status on the tenant.");
                }

            } catch (error) {

                oModel.setProperty("/tenantErrors", []);
                oModel.setProperty("/tenantErrorsMessageType", "Error");
                oModel.setProperty("/tenantErrorsMessage", error.message);

            } finally {

                oModel.setProperty("/tenantErrorsLoaded", true);
                oModel.setProperty("/loadingErrors", false);
            }
        },

        onExit: function () {
            clearTimeout(this._deployPollTimer);
        },

        onOpenSetup: async function () {

            if (!this._pSetupDialog) {

                this._pSetupDialog = this.loadFragment({
                    name: "iflowstudio.view.SetupDialog"
                });
            }

            const oDialog =
                await this._pSetupDialog;

            this._setupModel().setProperty("/message", "");

            oDialog.open();
        },

        onSettingsChange: function (oEvent) {

            const sId = oEvent.getSource().getId();
            const sSlot = sId.includes("secondary")
                ? "secondary"
                : (sId.includes("--cpi") ? "cpi" : "primary");
            const oModel = this._setupModel();

            oModel.setProperty(`/${sSlot}/apiKeyState`, "None");
            oModel.setProperty(`/${sSlot}/message`, "");
            oModel.setProperty("/message", "");
        },

        onTestSlot: async function (oEvent) {

            const sSlot =
                oEvent.getSource().data("slot");

            const oModel = this._setupModel();

            // testSetup only accepts these fields, "clear" is for saveSetup
            const { apiKey, url, model } = this._slotInput(sSlot);
            const oInput = sSlot === "cpi"
                ? { cpi: this._cpiInput() }
                : { apiKey, url, model };

            oModel.setProperty(`/${sSlot}/testing`, true);
            oModel.setProperty(`/${sSlot}/messageType`, "Information");
            oModel.setProperty(`/${sSlot}/message`, "Testing...");

            try {

                const oResult =
                    await this._postService(
                        "testSetup",
                        Object.assign({ slot: sSlot }, oInput)
                    );

                const oSlot = oModel.getProperty(`/${sSlot}`);

                Object.assign(oSlot, this._slotStatus(oSlot, oResult), {
                    messageType: oResult.ok ? "Success" : "Error",
                    message: oResult.ok
                        ? oResult.message + " Click Save to keep these settings."
                        : oResult.message
                });

                oModel.refresh(true);

            } catch (error) {

                oModel.setProperty(`/${sSlot}/messageType`, "Error");
                oModel.setProperty(`/${sSlot}/message`, error.message);

            } finally {

                oModel.setProperty(`/${sSlot}/testing`, false);
            }
        },

        onClearSecondary: function () {

            const oModel = this._setupModel();

            oModel.setProperty("/secondary/clear", true);
            oModel.setProperty("/secondary/apiKey", "");
            oModel.setProperty("/secondary/configured", false);
            oModel.setProperty("/secondary/keyHint", "");
            oModel.setProperty("/secondary/messageType", "Information");
            oModel.setProperty("/secondary/message", "The secondary model will be removed when you click Save.");
            Object.assign(
                oModel.getProperty("/secondary"),
                this._slotStatus({ configured: false })
            );
            oModel.refresh(true);
        },

        onSaveSetup: async function () {

            const oModel = this._setupModel();
            const oPrimary = this._slotInput("primary");

            if (!oModel.getProperty("/primary/configured") && !oPrimary.apiKey) {
                oModel.setProperty("/primary/apiKeyState", "Error");
                oModel.setProperty("/primary/apiKeyStateText", "The primary model needs an API key.");
                this.byId("primaryApiKey").focus();
                return;
            }

            oModel.setProperty("/saving", true);
            oModel.setProperty("/messageType", "Information");
            oModel.setProperty("/message", "Saving and testing the connection...");

            try {

                const oStatus =
                    await this._postService("saveSetup", {
                        primary: oPrimary,
                        secondary: this._slotInput("secondary"),
                        cpi: this._cpiInput()
                    });

                this._applySetupStatus(oStatus, oStatus.tests);

                const aTests = oStatus.tests || [];
                const bAllOk = aTests.every((t) => t.ok);
                const bAnyOk = aTests.some((t) => t.ok);

                oModel.setProperty(
                    "/messageType",
                    bAllOk ? "Success" : (bAnyOk ? "Warning" : "Error")
                );

                oModel.setProperty(
                    "/message",
                    `Saved to ${oStatus.envFile}. ` + (
                        bAllOk
                            ? "All models are connected."
                            : bAnyOk
                                ? "Some models could not connect, see details above."
                                : "The connection test failed, see details above."
                    )
                );

                MessageToast.show(
                    bAllOk ? "Settings saved, AI Hub connected." : "Settings saved, but a connection test failed."
                );

            } catch (error) {

                oModel.setProperty("/messageType", "Error");
                oModel.setProperty("/message", `Not saved: ${error.message}`);

            } finally {

                oModel.setProperty("/saving", false);
            }
        },

        _discardUnsavedSettings: function () {
            // Reload from the server so unsaved edits don't linger
            this._loadSetupStatus(false);
        },

        onCloseSetup: async function () {

            (await this._pSetupDialog).close();
            this._discardUnsavedSettings();
        },

        onSetupEscape: function (oPromise) {

            oPromise.resolve();
            this._discardUnsavedSettings();
        },

        // ------------------------------------------------------------
        // Attached images (sent with the scenario to draftFlow)
        // ------------------------------------------------------------

        onImagesSelected: async function (oEvent) {

            const oUploader = oEvent.getSource();
            const aFiles = Array.from(oEvent.getParameter("files") || []);
            oUploader.clear();

            const oViewModel = this.getView().getModel("view");
            const aImages = oViewModel.getProperty("/images").slice();

            for (const oFile of aFiles) {

                const sProblem = this._imageProblem(oFile, aImages);

                if (sProblem) {
                    MessageToast.show(`${oFile.name}: ${sProblem}`, { duration: 5000 });
                    continue;
                }

                try {
                    aImages.push(await this._readImage(oFile));
                } catch (error) {
                    MessageToast.show(`${oFile.name}: the file could not be read.`, { duration: 5000 });
                }
            }

            oViewModel.setProperty("/images", aImages);
        },

        // Returns why a file cannot be attached, or null when it can
        _imageProblem: function (oFile, aAttached) {

            if (!["image/png", "image/jpeg", "image/webp"].includes(this._mediaTypeOf(oFile))) {
                return "use a PNG, JPG, JPEG or WEBP image.";
            }

            if (aAttached.length >= IMAGE_RULES.maxCount) {
                return `you can attach at most ${IMAGE_RULES.maxCount} images.`;
            }

            if (oFile.size > IMAGE_RULES.maxFileBytes) {
                return "the image is larger than 3 MB.";
            }

            const iTotal = aAttached.reduce((iSum, o) => iSum + o.size, oFile.size);

            if (iTotal > IMAGE_RULES.maxTotalBytes) {
                return "the images are larger than 8 MB in total.";
            }

            return null;
        },

        // Browsers sometimes leave file.type empty, so fall back to the extension
        _mediaTypeOf: function (oFile) {

            if (oFile.type === "image/jpg") {
                return "image/jpeg";
            }

            return oFile.type || IMAGE_RULES.typeByExtension[(oFile.name.split(".").pop() || "").toLowerCase()];
        },

        _readImage: function (oFile) {

            return new Promise((resolve, reject) => {

                const oReader = new FileReader();

                oReader.onload = () => {
                    const sDataUrl = oReader.result;
                    const sMediaType = this._mediaTypeOf(oFile);
                    const sExt = (sMediaType || "").replace("image/", "").toUpperCase() || "IMG";
                    const sSize = oFile.size >= 1024 * 1024
                        ? `${(oFile.size / (1024 * 1024)).toFixed(1)} MB`
                        : `${Math.max(1, Math.round(oFile.size / 1024))} KB`;
                    resolve({
                        name: oFile.name,
                        mediaType: sMediaType,
                        size: oFile.size,
                        metaText: `${sExt} · ${sSize}`,
                        // Base64 without the "data:...;base64," prefix
                        data: sDataUrl.slice(sDataUrl.indexOf(",") + 1),
                        dataUrl: sDataUrl
                    });
                };

                oReader.onerror = () => reject(oReader.error);
                oReader.readAsDataURL(oFile);
            });
        },

        onRemoveImage: function (oEvent) {

            const iIndex = Number(
                oEvent.getSource().getBindingContext("view").getPath().split("/").pop()
            );

            const oViewModel = this.getView().getModel("view");
            const aImages = oViewModel.getProperty("/images").slice();
            aImages.splice(iIndex, 1);
            oViewModel.setProperty("/images", aImages);
        },

        onPreviewImage: function (oEvent) {
            const oCtx = oEvent.getSource().getBindingContext("view");
            const oImg = oCtx && oCtx.getObject();
            if (!oImg) {
                return;
            }
            const oDialog = new Dialog({
                title: oImg.name || "Attached image",
                contentWidth: "44rem",
                resizable: true,
                draggable: true,
                content: [
                    new VBox({
                        alignItems: "Center",
                        items: [
                            new Image({
                                src: oImg.dataUrl,
                                alt: oImg.name,
                                densityAware: false,
                                width: "100%"
                            })
                        ]
                    }).addStyleClass("sapUiSmallMargin")
                ],
                endButton: new Button({
                    text: "Close",
                    press: () => oDialog.close()
                }),
                afterClose: () => oDialog.destroy()
            });
            oDialog.open();
        },

        onClearScenario: function () {
            const oViewModel = this.getView().getModel("view");
            oViewModel.setProperty("/scenario", "");
            oViewModel.setProperty("/images", []);
        },

        // JSON list for draftFlow, or null when nothing is attached
        _imagesPayload: function () {

            const aImages = this.getView().getModel("view").getProperty("/images");

            return aImages.length
                ? JSON.stringify(aImages.map(({ name, mediaType, data }) => ({ name, mediaType, data })))
                : null;
        },

        // Identifies the attached images, so a generated flow is reused only
        // while they are unchanged
        _imagesKey: function () {

            return this.getView().getModel("view").getProperty("/images")
                .map(o => `${o.name}:${o.size}`)
                .join("|");
        },

        onGenerateIntegrationFlow: async function () {

            if (!this.getView().getModel("setup").getProperty("/configured")) {
                this.onOpenSetup();
                return;
            }

            const sPrompt = this.byId("scenarioInput").getValue().trim();

            if (!sPrompt) {
                MessageBox.warning("Please describe the integration scenario first.");
                return;
            }

            const oViewModel = this.getView().getModel("view");
            const bRefine = Boolean(
                oViewModel.getProperty("/generated") &&
                this._oGenerated &&
                oViewModel.getProperty("/promptMode") === "refine" &&
                (
                    (!oViewModel.getProperty("/readonlyImport") && this._oGenerated.flowJson) ||
                    Boolean(oViewModel.getProperty("/previewXml"))
                )
            );

            oViewModel.setProperty("/generating", true);

            try {

                MessageToast.show(bRefine ? "Updating integration flow..." : "Generating integration flow...");

                const sImagesKey = this._imagesKey();
                const oActionBody = {
                    prompt: sPrompt,
                    images: this._imagesPayload()
                };

                if (bRefine) {
                    this._oPendingRefineSnapshot = this._captureFlowSnapshot();
                    if (!oViewModel.getProperty("/readonlyImport") && this._oGenerated.flowJson) {
                        oActionBody.currentFlowJson = this._getEffectiveWorkingFlowJsonString();
                    } else {
                        oActionBody.currentIflwXml = oViewModel.getProperty("/previewXml") || "";
                        oActionBody.currentFlowName = oViewModel.getProperty("/flowName") || "";
                    }
                } else {
                    this._oPendingRefineSnapshot = null;
                }

                const oResult = await this._callAction("draftFlow", oActionBody);
                this._sDraftPrompt = sPrompt;
                this._sDraftImagesKey = sImagesKey;

                oViewModel.setProperty("/flowName", oResult.flowName);

                // The form is only for what the prompt left out: fields still
                // empty, plus a decision for each credential the prompt asked
                // to create that already exists on the tenant.
                if (this._needsDecisions(oResult)) {
                    // Stays busy until the dialog is confirmed or cancelled (afterClose).
                    this._openInputsDialog(oResult);
                    return;
                }

                // Everything was stated in the prompt -- compile directly.
                await this._completeFlow(oResult, {}, {});

            } catch (error) {
                this._oPendingRefineSnapshot = null;
                console.error("Integration flow generation failed:", error);
                MessageBox.error(error.message || "Unable to generate the integration flow.");
            }

            oViewModel.setProperty("/generating", false);
            this._loadSetupStatus(false);
        },

        // ------------------------------------------------------------
        // "Complete configuration" dialog
        // ------------------------------------------------------------

        _openInputsDialog: function (oDraftResult, sMode) {

            const oViewModel = this.getView().getModel("view");
            // Credentials the prompt defines are created on deploy, so they
            // are not asked for. Only fields that are still open are.
            const aOpenInputs = oDraftResult.inputs.filter(i => !i.willBeCreated);
            const aNewCredentials = oDraftResult.newCredentials || [];
            const aClashes = aNewCredentials.filter(c => c.exists === true);

            // One entry per name that already exists; the radio buttons write
            // their choice here, addressed by position (names are never paths)
            const oModel = new JSONModel({
                inputs: aOpenInputs.map(i => Object.assign({ value: i.currentValue, state: "None" }, i)),
                // "reuse" is the safe default for a name that already exists
                clashes: aClashes.map(c => ({ name: c.name, resolution: "reuse" }))
            });

            const oContent = new VBox({ width: "100%" }).addStyleClass("sapUiSmallMargin");

            aNewCredentials.forEach(oCred => {

                oContent.addItem(new MessageStrip({
                    text: oCred.exists === true
                        ? `Credential "${oCred.name}" (user ${oCred.user}) already exists on the tenant.`
                        : `New credential "${oCred.name}" (user ${oCred.user}) will be created on the tenant when you deploy.`,
                    type: oCred.exists === true ? "Warning" : "Information",
                    showIcon: true
                }).addStyleClass("sapUiSmallMarginBottom"));

                if (oCred.exists === true) {
                    const iClash = aClashes.indexOf(oCred);
                    oContent.addItem(new RadioButtonGroup({
                        columns: 2,
                        selectedIndex: 0,
                        select: (oEvent) => oModel.setProperty(
                            `/clashes/${iClash}/resolution`,
                            oEvent.getParameter("selectedIndex") === 1 ? "overwrite" : "reuse"
                        ),
                        buttons: [
                            new RadioButton({ text: "Use the existing one" }),
                            new RadioButton({ text: "Overwrite with the new password" })
                        ]
                    }).addStyleClass("sapUiSmallMarginBottom"));
                }
            });

            if (!oDraftResult.tenantConfigured) {
                oContent.addItem(new MessageStrip({
                    text: "The CPI tenant API is not configured, so security material cannot be listed. Type the exact names as they exist on your tenant.",
                    type: "Warning",
                    showIcon: true
                }).addStyleClass("sapUiSmallMarginBottom"));
            }

            oModel.getProperty("/inputs").forEach((oInput, iIndex) => {

                const sPath = `/inputs/${iIndex}`;
                const sKindLabel = SECURITY_KINDS[oInput.kind];

                oContent.addItem(new Label({
                    text: sKindLabel ? `${oInput.label} (${sKindLabel})` : oInput.label,
                    required: true,
                    wrapping: true
                }).addStyleClass("sapUiSmallMarginTop"));

                if (sKindLabel) {
                    const oCombo = new ComboBox({
                        width: "100%",
                        value: `{${sPath}/value}`,
                        valueState: `{${sPath}/state}`,
                        placeholder: oDraftResult.tenantConfigured ? "Loading from tenant..." : "Type the name",
                        showSecondaryValues: true
                    });
                    oContent.addItem(oCombo);
                    if (oDraftResult.tenantConfigured) {
                        this._loadSecurityMaterial(oInput.kind, oCombo);
                    }
                } else {
                    oContent.addItem(new Input({
                        width: "100%",
                        value: `{${sPath}/value}`,
                        valueState: `{${sPath}/state}`,
                        placeholder: PLACEHOLDERS[oInput.kind] || "",
                        type: oInput.kind === "Url" ? "Url" : "Text"
                    }));
                }
            });

            const oDialog = new Dialog({
                title: `Complete configuration: ${oDraftResult.flowName}`,
                contentWidth: "36rem",
                content: [oContent],
                beginButton: new Button({
                    text: sMode === "deploy" ? "Deploy" : "Generate",
                    type: "Emphasized",
                    press: async () => {
                        const oValues = this._collectInputs(oModel);
                        if (!oValues) {
                            return;
                        }
                        oDialog.setBusy(true);
                        try {
                            const oResolutions = this._collectResolutions(oModel);
                            if (sMode === "deploy") {
                                await this._completeAndDeploy(oDraftResult, oValues, oResolutions);
                            } else {
                                await this._completeFlow(oDraftResult, oValues, oResolutions);
                            }
                            oDialog.close();
                        } catch (error) {
                            MessageBox.error(error.message || "Unable to compile the integration flow.");
                        } finally {
                            oDialog.setBusy(false);
                        }
                    }
                }),
                endButton: new Button({
                    text: "Cancel",
                    press: () => oDialog.close()
                }),
                afterClose: () => {
                    oViewModel.setProperty("/generating", false);
                    this._oPendingRefineSnapshot = null;
                    oDialog.destroy();
                }
            });

            oDialog.setModel(oModel);
            this.getView().addDependent(oDialog);
            oDialog.open();
        },

        // True when the user has to decide something before the flow can be
        // completed: an open field, or a credential that already exists
        _needsDecisions: function (oDraftResult) {
            const aMissing = oDraftResult.inputs.filter(i => !i.currentValue && !i.willBeCreated);
            const aClashes = (oDraftResult.newCredentials || []).filter(c => c.exists === true);
            return aMissing.length > 0 || aClashes.length > 0;
        },

        // Deploy without an approved flow: draft it, then ask only what is open
        _reviewAndDeploy: async function (sPrompt) {

            const sImagesKey = this._imagesKey();
            const oDraft = await this._callAction("draftFlow", {
                prompt: sPrompt,
                images: this._imagesPayload()
            });
            this._sDraftPrompt = sPrompt;
            this._sDraftImagesKey = sImagesKey;

            if (this._needsDecisions(oDraft)) {
                this._openInputsDialog(oDraft, "deploy");
                return;
            }

            await this._completeAndDeploy(oDraft, {}, {});
        },

        // { "<credential name>": "reuse" | "overwrite" } for the existing names
        _collectResolutions: function (oModel) {
            return (oModel.getProperty("/clashes") || []).reduce(
                (o, c) => Object.assign(o, { [c.name]: c.resolution }),
                {}
            );
        },

        _completeAndDeploy: async function (oDraftResult, oValues, oResolutions) {

            const oCompleted = await this._callAction("completeFlow", {
                draft: JSON.stringify(oDraftResult.draft),
                inputs: JSON.stringify(oValues),
                draftId: oDraftResult.draftId || null
            });

            const oSetup = this._setupModel().getData();

            this._applyDeployment(
                await this._postService("deployFlow", {
                    prompt: this._sDraftPrompt,
                    packageId: oSetup.cpi.packageId || null,
                    flowJson: JSON.stringify(oCompleted.compilerJson),
                    draftId: oDraftResult.draftId || null,
                    resolutions: JSON.stringify(oResolutions || {})
                })
            );

            this.getView().getModel("view").setProperty("/activeTab", "deploy");
        },

        _loadSecurityMaterial: async function (sKind, oCombo) {
            try {
                const aItems = await this._callFunction("listSecurityMaterial", { kind: sKind });
                aItems.forEach(oItem => oCombo.addItem(new ListItem({
                    key: oItem.name,
                    text: oItem.name,
                    additionalText: oItem.description
                })));
                oCombo.setPlaceholder(aItems.length ? "Select from tenant" : `No ${SECURITY_KINDS[sKind]} found on the tenant`);
            } catch (error) {
                oCombo.setPlaceholder("Type the name");
                MessageToast.show(`Could not load ${SECURITY_KINDS[sKind]}: ${error.message}`);
            }
        },

        /** Returns { key: value }, or null (and marks the fields) when something is missing/invalid. */
        _collectInputs: function (oModel) {
            const oValues = {};
            let bValid = true;

            oModel.getProperty("/inputs").forEach((oInput, iIndex) => {
                const sValue = (oInput.value || "").trim();
                const bBad = !sValue || (oInput.kind === "Url" && !/^https?:\/\/\S+/i.test(sValue));
                oModel.setProperty(`/inputs/${iIndex}/state`, bBad ? "Error" : "None");
                bValid = bValid && !bBad;
                oValues[oInput.key] = sValue;
            });

            if (!bValid) {
                MessageToast.show("Please fill in every field (endpoints must start with http:// or https://).");
                return null;
            }
            return oValues;
        },

        // Compiles the approved draft and shows it for review. Nothing is
        // downloaded here: the user saves the ZIP with "Download .zip".
        _completeFlow: async function (oDraftResult, oValues, oResolutions) {
            const oPendingSnap = this._oPendingRefineSnapshot;
            this._oPendingRefineSnapshot = null;

            const oResult = await this._callAction("completeFlow", {
                draft: JSON.stringify(oDraftResult.draft),
                inputs: JSON.stringify(oValues),
                draftId: oDraftResult.draftId || null
            });

            if (oPendingSnap) {
                this._pushUndoSnapshot(oPendingSnap);
            } else {
                this._undoStack = [];
            }

            let sDraftId = oDraftResult.draftId || null;
            let sResolutions = JSON.stringify(oResolutions || {});
            let aPendingCredentials = oResult.pendingCredentials || [];

            if (!sDraftId && oPendingSnap?.generated?.draftId) {
                const sJsonStr = JSON.stringify(oResult.compilerJson || {});
                const aRetained = (oPendingSnap.generated.pendingCredentials || [])
                    .filter(sName => sJsonStr.includes(sName));
                if (aRetained.length) {
                    sDraftId = oPendingSnap.generated.draftId;
                    sResolutions = oPendingSnap.generated.resolutions || "{}";
                    aPendingCredentials = Array.from(new Set(aPendingCredentials.concat(aRetained)));
                }
            }

            this._applyCompiledFlowResult(oResult, {
                prompt: this._sDraftPrompt,
                imagesKey: this._sDraftImagesKey,
                draftId: sDraftId,
                resolutions: sResolutions,
                pendingCredentials: aPendingCredentials,
                dirty: false,
                toast: oPendingSnap ? "Integration flow updated." : "Integration flow generated."
            });
        },

        // Shared state updater for both initial/refined AI generation and manual recompilation
        _applyCompiledFlowResult: function (oResult, oMeta) {
            const oCompilerJson = oResult.compilerJson || {};

            // Download and deploy both ship exactly this flow instead of regenerating it
            this._oGenerated = {
                prompt: oMeta.prompt !== undefined ? oMeta.prompt : (this._oGenerated?.prompt || ""),
                imagesKey: oMeta.imagesKey !== undefined ? oMeta.imagesKey : (this._oGenerated?.imagesKey || ""),
                flowJson: JSON.stringify(oCompilerJson),
                zipBase64: oResult.zipBase64,
                fileName: oResult.fileName,
                // Needed again at deploy time, when the credentials the
                // prompt defined are created (the passwords stay on the server)
                draftId: oMeta.draftId !== undefined ? oMeta.draftId : null,
                resolutions: oMeta.resolutions !== undefined ? oMeta.resolutions : "{}",
                pendingCredentials: oMeta.pendingCredentials || oResult.pendingCredentials || []
            };

            this._oWorkingFlowJson = this._cloneJson(oCompilerJson);
            this._oNodeMap = oResult.nodeMap || {};
            this._oCurrentPreview = oResult.preview || null;
            this._invalidJsonFields = new Set();

            // Server-side rearranged flow: { name, svg, snapshot, xml } (or null).
            // It is handed to the viewer before the page is updated, so the
            // element shows it as soon as it is put on the page.
            IflowViewer.setCurrentPreview(this._oCurrentPreview);

            const oViewModel = this.getView().getModel("view");
            this._previewSeq = (this._previewSeq || 0) + 1;
            oViewModel.setProperty("/flowName", oResult.flowName || oCompilerJson.name || "");
            oViewModel.setProperty("/generatedAt", new Date().toLocaleString());
            oViewModel.setProperty("/previewHtml", this._previewMarkup(this._oCurrentPreview));
            oViewModel.setProperty("/previewXml", this._oCurrentPreview?.xml || "");
            oViewModel.setProperty("/zoomPercent", 100);
            oViewModel.setProperty("/activeTab", "diagram");
            oViewModel.setProperty("/generated", true);
            oViewModel.setProperty("/readonlyImport", false);
            oViewModel.setProperty("/dirty", Boolean(oMeta.dirty));
            oViewModel.setProperty("/canUndo", this._undoStack.length > 0);
            oViewModel.setProperty("/promptMode", "refine");

            const aPending = this._oGenerated.pendingCredentials || [];
            let sText = oMeta.dirty
                ? "Changes saved and flow recompiled. Review the updated diagram before downloading or deploying."
                : "Integration flow generated. Click any node in the diagram to inspect or edit it, or describe changes below to update it.";
            let sType = "Success";

            if (oResult.layoutArranged === false) {
                sText = `Integration flow compiled, but its layout could not be rearranged: ${(oResult.layoutWarnings || []).join(" ")} The .zip still contains the flow.`;
                sType = "Warning";
            } else if (aPending.length) {
                sText = `Integration flow ready. It references ${aPending.join(", ")}, which only exists on the tenant after you deploy from here.`;
            }

            oViewModel.setProperty("/generatedMessage", sText);
            oViewModel.setProperty("/generatedMessageType", sType);

            const oInspector = this.getView().getModel("inspector");
            oInspector.setProperty("/dirty", false);
            oInspector.setProperty("/error", "");
            this._syncExternalizedCount();
            const sSelected = oMeta.reselectBpmnId || oInspector.getProperty("/selectedBpmnId");

            window.setTimeout(() => {
                const oFoundEntry = sSelected
                    ? (this._oNodeMap[sSelected] || Object.values(this._oNodeMap).find(e => e.id === sSelected))
                    : null;
                const sResolvedBpmnId = oFoundEntry?.bpmnId || (this._oNodeMap[sSelected] ? sSelected : "");
                if (sResolvedBpmnId && this._oNodeMap[sResolvedBpmnId]) {
                    IflowViewer.setSelectedNode(sResolvedBpmnId);
                    this._onDiagramNodeSelect(sResolvedBpmnId);
                } else {
                    oInspector.setProperty("/visible", false);
                    oInspector.setProperty("/selectedBpmnId", "");
                    this._oActiveTarget = null;
                }
            }, 0);

            if (oMeta.toast) {
                MessageToast.show(oMeta.toast);
            }
        },

        // Places the <cpi-iflow-viewer> element in seamless studio canvas mode.
        _previewMarkup: function (oPreview) {
            if (!oPreview || !oPreview.svg) {
                return `<div class="flowPreviewEmpty">No diagram preview is available for this flow.</div>`;
            }
            return `<cpi-iflow-viewer studio="true" data-preview="${this._previewSeq}"></cpi-iflow-viewer>`;
        },

        // The active flow on screen (regenerates on Deploy only if switched to "Generate new" with a new prompt)
        _currentGenerated: function () {
            if (!this._oGenerated) {
                return null;
            }
            const oViewModel = this.getView().getModel("view");
            if (oViewModel.getProperty("/dirty") || oViewModel.getProperty("/promptMode") === "refine") {
                return this._oGenerated;
            }
            const sPrompt = this.byId("scenarioInput").getValue().trim();
            return this._oGenerated.prompt === sPrompt &&
                this._oGenerated.imagesKey === this._imagesKey()
                ? this._oGenerated
                : null;
        },

        // Saves the generated, rearranged ZIP to the local computer on request
        onDownload: function () {

            if (this.getView().getModel("inspector").getProperty("/dirty")) {
                MessageBox.warning("You have unsaved edits in the inspector drawer. Click 'Save Changes' or 'Reset to Default' before downloading.");
                return;
            }

            const oGenerated = this._oGenerated;

            if (!oGenerated) {
                MessageBox.warning("Generate an integration flow first before downloading.");
                return;
            }

            const aBytes = Uint8Array.from(atob(oGenerated.zipBase64), c => c.charCodeAt(0));
            const sObjectUrl = window.URL.createObjectURL(new Blob([aBytes], { type: "application/zip" }));
            const oLink = document.createElement("a");
            oLink.href = sObjectUrl;
            oLink.download = oGenerated.fileName;
            document.body.appendChild(oLink);
            oLink.click();
            oLink.remove();
            window.URL.revokeObjectURL(sObjectUrl);

            const aPending = oGenerated.pendingCredentials;
            MessageToast.show(
                aPending.length
                    ? `ZIP downloaded. It references ${aPending.join(", ")}, which only exists on the tenant after you deploy from here.`
                    : "Integration flow ZIP downloaded successfully.",
                aPending.length ? { duration: 6000 } : undefined
            );
        },

        // ------------------------------------------------------------
        // Phase 1: Interactive Diagram Inspector, Structural Edits & Undo
        // ------------------------------------------------------------

        _cloneJson: function (oValue) {
            return oValue === undefined ? undefined : JSON.parse(JSON.stringify(oValue));
        },

        _ensureEditorSchema: async function () {
            if (!this._oEditorSchema) {
                this._oEditorSchema = await this._callFunction("getEditorCapabilities", {});
            }
            return this._oEditorSchema;
        },

        _getEffectiveWorkingFlowJsonString: function () {
            return JSON.stringify(
                this._oWorkingFlowJson || (this._oGenerated ? JSON.parse(this._oGenerated.flowJson) : {})
            );
        },

        _captureFlowSnapshot: function () {
            const oViewModel = this.getView().getModel("view");
            const oInspector = this.getView().getModel("inspector");
            return {
                generated: this._cloneJson(this._oGenerated),
                nodeMap: this._cloneJson(this._oNodeMap || {}),
                preview: this._cloneJson(this._oCurrentPreview || null),
                flowName: oViewModel.getProperty("/flowName"),
                readonlyImport: Boolean(oViewModel.getProperty("/readonlyImport")),
                dirty: oViewModel.getProperty("/dirty"),
                generatedMessage: oViewModel.getProperty("/generatedMessage"),
                generatedMessageType: oViewModel.getProperty("/generatedMessageType"),
                selectedBpmnId: oInspector.getProperty("/selectedBpmnId")
            };
        },

        _pushUndoSnapshot: function (oSnapshot) {
            this._undoStack.push(oSnapshot);
            if (this._undoStack.length > 20) {
                this._undoStack.shift();
            }
            this.getView().getModel("view").setProperty("/canUndo", this._undoStack.length > 0);
        },

        onUndoEdit: function () {
            if (!this._undoStack.length) {
                return;
            }
            const oSnap = this._undoStack.pop();
            this._oGenerated = oSnap.generated;
            this._oWorkingFlowJson = oSnap.generated ? JSON.parse(oSnap.generated.flowJson) : null;
            this._oNodeMap = oSnap.nodeMap || {};
            this._oCurrentPreview = oSnap.preview || null;
            this._invalidJsonFields = new Set();

            IflowViewer.setCurrentPreview(this._oCurrentPreview);

            const oViewModel = this.getView().getModel("view");
            this._previewSeq = (this._previewSeq || 0) + 1;
            oViewModel.setProperty("/flowName", oSnap.flowName || "");
            oViewModel.setProperty("/readonlyImport", Boolean(oSnap.readonlyImport));
            oViewModel.setProperty("/previewHtml", this._previewMarkup(this._oCurrentPreview));
            oViewModel.setProperty("/previewXml", this._oCurrentPreview?.xml || "");
            oViewModel.setProperty("/zoomPercent", 100);
            oViewModel.setProperty("/dirty", Boolean(oSnap.dirty));
            oViewModel.setProperty("/generatedMessage", oSnap.generatedMessage || "");
            oViewModel.setProperty("/generatedMessageType", oSnap.generatedMessageType || "Success");
            oViewModel.setProperty("/canUndo", this._undoStack.length > 0);

            const oInspector = this.getView().getModel("inspector");
            oInspector.setProperty("/dirty", false);
            oInspector.setProperty("/error", "");
            this._syncExternalizedCount();

            window.setTimeout(() => {
                if (oSnap.selectedBpmnId && this._oNodeMap[oSnap.selectedBpmnId]) {
                    IflowViewer.setSelectedNode(oSnap.selectedBpmnId);
                    this._onDiagramNodeSelect(oSnap.selectedBpmnId);
                } else {
                    oInspector.setProperty("/visible", false);
                    oInspector.setProperty("/selectedBpmnId", "");
                    this._oActiveTarget = null;
                }
            }, 0);

            MessageToast.show("Reverted last change.");
        },

        // ------------------------------------------------------------
        // Import from Local ZIP / .iflw or Pull from CPI Tenant
        // ------------------------------------------------------------

        _readBinaryFileAsBase64: function (oFile) {
            return new Promise((resolve, reject) => {
                const oReader = new FileReader();
                oReader.onload = () => {
                    const sDataUrl = String(oReader.result || "");
                    resolve(sDataUrl.slice(sDataUrl.indexOf(",") + 1));
                };
                oReader.onerror = () => reject(oReader.error || new Error("Could not read file."));
                oReader.readAsDataURL(oFile);
            });
        },

        onOpenImportDialog: function () {
            const oSetup = this._setupModel().getData();
            const bTenantConfigured = Boolean(oSetup?.cpi?.configured);

            const oImportModel = new JSONModel({
                sourceMode: "zip",
                fileName: "",
                fileBase64: "",
                autoArrange: true,
                packageId: oSetup?.cpi?.packageId || "cpipackage",
                loadingArtifacts: false,
                artifactsLoaded: false,
                artifacts: [],
                selectedArtifactId: "",
                selectedVersion: "active",
                cpiNotice: bTenantConfigured
                    ? "Load integration flows from your configured CPI package."
                    : "Configure your CPI tenant credentials in Settings first to pull flows directly from CPI."
            });

            const oUploader = new FileUploader({
                width: "100%",
                fileType: ["zip", "iflw"],
                placeholder: "Choose a CPI .zip or .iflw file",
                change: async (oEvent) => {
                    const oFile = oEvent.getParameter("files")?.[0];
                    if (!oFile) {
                        return;
                    }
                    if (oFile.size > 10 * 1024 * 1024) {
                        MessageBox.error("File exceeds the 10 MB limit.");
                        return;
                    }
                    try {
                        const sBase64 = await this._readBinaryFileAsBase64(oFile);
                        oImportModel.setProperty("/fileName", oFile.name);
                        oImportModel.setProperty("/fileBase64", sBase64);
                    } catch (err) {
                        MessageBox.error(err.message);
                    }
                }
            });

            const oArtifactCombo = new ComboBox({
                width: "100%",
                selectedKey: "{/selectedArtifactId}",
                placeholder: "Click Load Flows first",
                showSecondaryValues: true,
                selectionChange: (e) => {
                    const oItem = e.getParameter("selectedItem");
                    const sId = oItem?.getKey();
                    const oFound = (oImportModel.getProperty("/artifacts") || []).find(a => a.id === sId);
                    if (oFound) {
                        oImportModel.setProperty("/selectedArtifactId", oFound.id);
                    }
                }
            });

            const fnLoadArtifacts = async () => {
                const sPkg = (oImportModel.getProperty("/packageId") || "").trim();
                if (!sPkg) {
                    MessageToast.show("Enter a CPI Package ID first.");
                    return;
                }
                oImportModel.setProperty("/loadingArtifacts", true);
                try {
                    const oRes = await this._callFunction("listPackageArtifacts", { packageId: sPkg });
                    const aList = oRes.artifacts || [];
                    oImportModel.setProperty("/artifacts", aList);
                    oImportModel.setProperty("/artifactsLoaded", true);
                    oArtifactCombo.removeAllItems();
                    aList.forEach(a => oArtifactCombo.addItem(new ListItem({
                        key: a.id,
                        text: `${a.name} (${a.id})`,
                        additionalText: `v${a.version}`
                    })));
                    if (aList.length) {
                        oImportModel.setProperty("/selectedArtifactId", aList[0].id);
                        oImportModel.setProperty("/cpiNotice", `Found ${aList.length} integration flow(s) in "${sPkg}".`);
                    } else {
                        oImportModel.setProperty("/cpiNotice", `No integration flows found in "${sPkg}".`);
                    }
                } catch (err) {
                    oImportModel.setProperty("/cpiNotice", err.message);
                } finally {
                    oImportModel.setProperty("/loadingArtifacts", false);
                }
            };

            const oZipBox = new VBox({
                visible: "{= ${/sourceMode} === 'zip' }"
            });
            oZipBox.addItem(new Label({ text: "Integration Flow File (.zip or .iflw)", required: true }));
            oZipBox.addItem(oUploader.addStyleClass("sapUiSmallMarginBottom"));
            oZipBox.addItem(new Text({
                visible: "{= !!${/fileName} }",
                text: "{= 'Ready to import: ' + ${/fileName} }"
            }).addStyleClass("inspectorFieldHint"));

            const oCpiBox = new VBox({
                visible: "{= ${/sourceMode} === 'cpi' }"
            });
            oCpiBox.addItem(new MessageStrip({
                text: "{/cpiNotice}",
                type: bTenantConfigured ? "Information" : "Warning",
                showIcon: true
            }).addStyleClass("sapUiSmallMarginBottom"));
            oCpiBox.addItem(new Label({ text: "CPI Package ID", required: true }));
            const oPkgRow = new HBox({ width: "100%", alignItems: "Center" });
            oPkgRow.addItem(new Input({
                width: "100%",
                value: "{/packageId}",
                enabled: bTenantConfigured
            }).addStyleClass("sapUiTinyMarginEnd"));
            oPkgRow.addItem(new Button({
                text: "Load Flows",
                icon: "sap-icon://refresh",
                busy: "{/loadingArtifacts}",
                enabled: bTenantConfigured,
                press: fnLoadArtifacts
            }));
            oCpiBox.addItem(oPkgRow.addStyleClass("sapUiSmallMarginBottom"));
            oCpiBox.addItem(new Label({ text: "Integration Flow", required: true }));
            oCpiBox.addItem(oArtifactCombo.addStyleClass("sapUiSmallMarginBottom"));
            oCpiBox.addItem(new Label({ text: "Version to Pull" }));
            oCpiBox.addItem(new Input({
                width: "100%",
                value: "{/selectedVersion}",
                placeholder: "active (or e.g. 1.0.2)",
                enabled: bTenantConfigured
            }));

            const oContainer = new VBox();
            oContainer.addItem(new SegmentedButton({
                width: "100%",
                selectedKey: "{/sourceMode}",
                items: [
                    new SegmentedButtonItem({ key: "zip", text: "Upload .zip / .iflw", icon: "sap-icon://upload" }),
                    new SegmentedButtonItem({ key: "cpi", text: "Pull from SAP CPI", icon: "sap-icon://cloud" })
                ]
            }).addStyleClass("sapUiSmallMarginBottom"));
            oContainer.addItem(oZipBox);
            oContainer.addItem(oCpiBox);
            oContainer.addItem(new CheckBox({
                text: "Beautify / auto-arrange diagram layout",
                selected: "{/autoArrange}"
            }).addStyleClass("sapUiSmallMarginTop"));

            const oDialog = new Dialog({
                title: "Import Integration Flow",
                contentWidth: "33rem",
                content: [oContainer],
                beginButton: new Button({
                    text: "Import",
                    type: "Emphasized",
                    press: async () => {
                        const sMode = oImportModel.getProperty("/sourceMode");
                        const bArrange = Boolean(oImportModel.getProperty("/autoArrange"));
                        oDialog.setBusy(true);
                        try {
                            let oResult;
                            if (sMode === "zip") {
                                const sBase64 = oImportModel.getProperty("/fileBase64");
                                const sName = oImportModel.getProperty("/fileName");
                                if (!sBase64) {
                                    MessageToast.show("Select a .zip or .iflw file first.");
                                    oDialog.setBusy(false);
                                    return;
                                }
                                oResult = await this._callAction("importFlowFromZip", {
                                    fileName: sName,
                                    contentBase64: sBase64,
                                    autoArrange: bArrange
                                });
                            } else {
                                const sArtifactId = oArtifactCombo.getSelectedKey() || oImportModel.getProperty("/selectedArtifactId");
                                const sPkg = (oImportModel.getProperty("/packageId") || "").trim();
                                const sVer = (oImportModel.getProperty("/selectedVersion") || "").trim() || "active";
                                if (!sArtifactId) {
                                    MessageToast.show("Load and select an integration flow first.");
                                    oDialog.setBusy(false);
                                    return;
                                }
                                oResult = await this._callAction("importFlowFromCpi", {
                                    packageId: sPkg,
                                    artifactId: sArtifactId,
                                    version: sVer,
                                    autoArrange: bArrange
                                });
                            }
                            this._applyImportedFlowResult(oResult);
                            oDialog.close();
                        } catch (error) {
                            MessageBox.error(error.message || "Unable to import integration flow.");
                        } finally {
                            oDialog.setBusy(false);
                        }
                    }
                }),
                endButton: new Button({
                    text: "Cancel",
                    press: () => oDialog.close()
                }),
                afterClose: () => oDialog.destroy()
            });

            oDialog.addStyleClass("sapUiContentPadding");
            oDialog.setModel(oImportModel);
            this.getView().addDependent(oDialog);
            oDialog.open();
        },

        _applyImportedFlowResult: function (oResult) {
            const bEditable = oResult.mode === "editable" && Boolean(oResult.compilerJson);
            this._undoStack = [];
            this._invalidJsonFields = new Set();
            this._oActiveTarget = null;
            this._oCurrentPreview = oResult.preview || null;

            if (bEditable) {
                this._applyCompiledFlowResult(
                    {
                        flowName: oResult.flowName,
                        fileName: oResult.fileName,
                        compilerJson: oResult.compilerJson,
                        nodeMap: oResult.nodeMap || {},
                        zipBase64: oResult.zipBase64,
                        preview: oResult.preview,
                        pendingCredentials: [],
                        layoutArranged: true
                    },
                    {
                        prompt: oResult.flowName,
                        imagesKey: "",
                        dirty: false,
                        toast: `Imported "${oResult.flowName}" (${Object.keys(oResult.nodeMap || {}).length ? "ready to edit" : "loaded"}).`
                    }
                );
                return;
            }

            // Read-only / arrange-preserving mode (contains SAP elements outside compiler schema)
            this._oGenerated = {
                prompt: oResult.flowName,
                imagesKey: "",
                flowJson: null,
                rawZipBase64: oResult.zipBase64,
                zipBase64: oResult.zipBase64,
                fileName: oResult.fileName,
                draftId: null,
                resolutions: "{}",
                pendingCredentials: []
            };
            this._oWorkingFlowJson = null;
            this._oNodeMap = {};

            IflowViewer.setCurrentPreview(this._oCurrentPreview);

            const oViewModel = this.getView().getModel("view");
            this._previewSeq = (this._previewSeq || 0) + 1;
            oViewModel.setProperty("/flowName", oResult.flowName || "ImportedFlow");
            oViewModel.setProperty("/generatedAt", new Date().toLocaleString());
            oViewModel.setProperty("/previewHtml", this._previewMarkup(this._oCurrentPreview));
            oViewModel.setProperty("/previewXml", this._oCurrentPreview?.xml || "");
            oViewModel.setProperty("/zoomPercent", 100);
            oViewModel.setProperty("/activeTab", "diagram");
            oViewModel.setProperty("/generated", true);
            oViewModel.setProperty("/readonlyImport", true);
            oViewModel.setProperty("/promptMode", "refine");
            oViewModel.setProperty("/dirty", false);
            oViewModel.setProperty("/canUndo", false);

            const aReasons = (oResult.unsupported || []).concat(oResult.warnings || []);
            oViewModel.setProperty(
                "/generatedMessage",
                `Imported "${oResult.flowName}" in View / Beautify / CPI-Push mode (some SAP elements are outside our compiler's schema so interactive inspector editing is locked; AI chat "Update" will still reference this flow): ${aReasons.slice(0, 3).join("; ")}`
            );
            oViewModel.setProperty("/generatedMessageType", "Warning");

            const oInspector = this.getView().getModel("inspector");
            oInspector.setProperty("/visible", false);
            oInspector.setProperty("/dirty", false);
            oInspector.setProperty("/error", "");
            oInspector.setProperty("/selectedBpmnId", "");
            oInspector.setProperty("/externalizedCount", 0);

            MessageToast.show(`Imported "${oResult.flowName}" (View & CPI push mode).`);
        },

        onSelectFlowRoot: function () {
            if (!this._oWorkingFlowJson) {
                return;
            }
            IflowViewer.setSelectedNode("Participant_Process_1");
            this._onDiagramNodeSelect("Participant_Process_1");
        },

        onShowGeneralTab: function () {
            this._switchInspectorSubTab("general");
        },

        onShowAdapterTab: function () {
            this._switchInspectorSubTab("adapter");
        },

        onShowParametersTab: function () {
            this._switchInspectorSubTab("parameters");
        },

        onShowHeadersAuthTab: function () {
            this._switchInspectorSubTab("headersAuth");
        },

        onShowExternalizedTab: function () {
            if (!this._oWorkingFlowJson) {
                return;
            }
            if (!this._oActiveTarget) {
                IflowViewer.setSelectedNode("Participant_Process_1");
                this._onDiagramNodeSelect("Participant_Process_1", "externalized");
                return;
            }
            this._switchInspectorSubTab("externalized");
        },

        _switchInspectorSubTab: function (sTab) {
            const oInspector = this.getView().getModel("inspector");
            oInspector.setProperty("/activeSubTab", sTab);
            const sSelected = oInspector.getProperty("/selectedBpmnId");
            if (sSelected && this._oActiveTarget) {
                this._populateInspector(sSelected, this._oActiveTarget);
            }
        },

        _onDiagramNodeSelect: async function (sBpmnId, sPreferredTab) {
            const oInspector = this.getView().getModel("inspector");
            if (!sBpmnId || !this._oWorkingFlowJson) {
                oInspector.setProperty("/visible", false);
                oInspector.setProperty("/selectedBpmnId", "");
                oInspector.setProperty("/canDelete", false);
                oInspector.setProperty("/canAddAfter", false);
                this._oActiveTarget = null;
                return;
            }

            const oTarget = this._oNodeMap && this._oNodeMap[sBpmnId];
            if (!oTarget) {
                oInspector.setProperty("/visible", false);
                oInspector.setProperty("/selectedBpmnId", "");
                oInspector.setProperty("/canDelete", false);
                oInspector.setProperty("/canAddAfter", false);
                this._oActiveTarget = null;
                return;
            }

            try {
                await this._ensureEditorSchema();
            } catch (error) {
                oInspector.setProperty("/error", `Could not load compiler schema: ${error.message}`);
            }

            const bIsCall = ["HttpCall", "JdbcCall", "ProcessDirectCall"].includes(oTarget.type);
            const bHasAdapterTab = oTarget.target === "sender" || oTarget.target === "receiver" || bIsCall;
            oInspector.setProperty("/showAdapterTab", bHasAdapterTab);

            let sTab = sPreferredTab || oInspector.getProperty("/activeSubTab") || "parameters";
            if (!sPreferredTab) {
                if (oTarget.target === "sender" || oTarget.target === "receiver") {
                    sTab = "adapter";
                } else if (oTarget.target === "flow" || oTarget.target === "subProcess" || oTarget.target === "exceptionSubprocess") {
                    sTab = "general";
                } else if (sTab === "adapter" && !bHasAdapterTab) {
                    sTab = "parameters";
                } else if (sTab === "externalized") {
                    sTab = "parameters";
                }
            }
            if (sTab === "adapter" && !bHasAdapterTab) {
                sTab = "parameters";
            }

            this._oActiveTarget = oTarget;
            oInspector.setProperty("/activeSubTab", sTab);
            oInspector.setProperty("/selectedBpmnId", sBpmnId);
            oInspector.setProperty("/visible", true);
            await this._populateInspector(sBpmnId, oTarget);
        },

        _markInspectorDirty: function () {
            this.getView().getModel("inspector").setProperty("/dirty", true);
            this._syncExternalizedCount();
        },

        _extractPlaceholderKey: function (vVal) {
            if (typeof vVal !== "string") {
                return null;
            }
            const oMatch = /^\{\{(.+?)\}\}$/.exec(vVal.trim());
            return oMatch ? oMatch[1] : null;
        },

        _collectExternalizedRefs: function (oFlow) {
            const oByKey = new Map();
            if (!oFlow) {
                return [];
            }

            const addRef = (sKey, oOwner, sPropKey, sLocation) => {
                if (!oByKey.has(sKey)) {
                    oByKey.set(sKey, {
                        key: sKey,
                        defaultValue: oFlow.externalizedParameters?.[sKey] ?? "",
                        refs: []
                    });
                }
                if (oOwner && sPropKey) {
                    oByKey.get(sKey).refs.push({ owner: oOwner, propKey: sPropKey, location: sLocation });
                }
            };

            const scanObject = (oObj, sLocation) => {
                if (!oObj || typeof oObj !== "object") {
                    return;
                }
                Object.entries(oObj).forEach(([k, v]) => {
                    const sParamKey = this._extractPlaceholderKey(v);
                    if (sParamKey) {
                        addRef(sParamKey, oObj, k, `${sLocation}.${k}`);
                    }
                });
            };

            scanObject(oFlow.sender?.config, `Sender (${oFlow.sender?.type || "Adapter"})`);
            scanObject(oFlow.receiver?.config, `Receiver (${oFlow.receiver?.type || "Adapter"})`);
            (oFlow.components || []).forEach(c => scanObject(c.config, c.config?.name || c.id));
            (oFlow.subProcesses || []).forEach(s => (s.components || []).forEach(c => scanObject(c.config, c.config?.name || c.id)));
            (oFlow.exceptionSubprocesses || []).forEach(ex => (ex.components || []).forEach(c => scanObject(c.config, c.config?.name || c.id)));

            Object.entries(oFlow.externalizedParameters || {}).forEach(([k, v]) => {
                if (!oByKey.has(k)) {
                    oByKey.set(k, { key: k, defaultValue: v ?? "", refs: [] });
                }
            });

            return Array.from(oByKey.values());
        },

        _syncExternalizedCount: function () {
            const oInspector = this.getView()?.getModel("inspector");
            if (!oInspector) {
                return;
            }
            const aEntries = this._collectExternalizedRefs(this._oWorkingFlowJson);
            oInspector.setProperty("/externalizedCount", aEntries.length);
        },

        _suggestParamKey: function (sScopeLabel, sFieldKey) {
            const sCleanScope = String(sScopeLabel || "Flow").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
            const sCleanField = String(sFieldKey || "Param").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
            return `${sCleanScope}_${sCleanField}`;
        },

        _toggleExternalizeField: function (oConfig, sFieldKey, sScopeLabel) {
            const oFlow = this._oWorkingFlowJson;
            if (!oFlow || !oConfig) {
                return;
            }
            if (!oFlow.externalizedParameters || typeof oFlow.externalizedParameters !== "object") {
                oFlow.externalizedParameters = {};
            }
            const sExistingKey = this._extractPlaceholderKey(oConfig[sFieldKey]);
            if (sExistingKey) {
                const vRestored = oFlow.externalizedParameters[sExistingKey];
                oConfig[sFieldKey] = vRestored !== undefined ? String(vRestored) : "";
                const aStillUsed = this._collectExternalizedRefs(oFlow)
                    .find(item => item.key === sExistingKey && item.refs.length > 0);
                if (!aStillUsed) {
                    delete oFlow.externalizedParameters[sExistingKey];
                }
            } else {
                const sParamKey = this._suggestParamKey(sScopeLabel, sFieldKey);
                const sCurrentVal = oConfig[sFieldKey] === undefined ? "" : String(oConfig[sFieldKey]);
                oFlow.externalizedParameters[sParamKey] = sCurrentVal;
                oConfig[sFieldKey] = `{{${sParamKey}}}`;
            }
            this._markInspectorDirty();
            const oInspector = this.getView().getModel("inspector");
            this._populateInspector(oInspector.getProperty("/selectedBpmnId"), this._oActiveTarget);
        },

        _resolveTargetScope: function (oFlowJson, oTarget) {
            if (!oFlowJson || !oTarget) {
                return null;
            }
            if (oTarget.target === "component") {
                const aConns = oFlowJson.connections || (oFlowJson.connections = []);
                return {
                    components: oFlowJson.components || (oFlowJson.components = []),
                    connections: aConns,
                    hasConnections: true,
                    startId: "sender",
                    endId: oFlowJson.receiver ? "receiver" : null,
                    index: oTarget.index,
                    component: oFlowJson.components?.[oTarget.index]
                };
            }
            if (oTarget.target === "subComponent") {
                const oSub = oFlowJson.subProcesses?.[oTarget.subIndex];
                if (!oSub) {
                    return null;
                }
                const bHasConns = Array.isArray(oSub.connections);
                return {
                    components: oSub.components || (oSub.components = []),
                    connections: bHasConns ? oSub.connections : [],
                    hasConnections: bHasConns,
                    startId: "__start__",
                    endId: null,
                    index: oTarget.index,
                    component: oSub.components?.[oTarget.index]
                };
            }
            if (oTarget.target === "exComponent") {
                const oEx = oFlowJson.exceptionSubprocesses?.[oTarget.exIndex];
                if (!oEx) {
                    return null;
                }
                const bHasConns = Array.isArray(oEx.connections);
                return {
                    components: oEx.components || (oEx.components = []),
                    connections: bHasConns ? oEx.connections : [],
                    hasConnections: bHasConns,
                    startId: "__start__",
                    endId: null,
                    index: oTarget.index,
                    component: oEx.components?.[oTarget.index]
                };
            }
            return null;
        },

        _populateInspector: async function (sBpmnId, oTarget) {
            const oInspector = this.getView().getModel("inspector");
            const oFormBox = this.byId("inspectorFormBox");
            const oFlow = this._oWorkingFlowJson;

            oFormBox.destroyItems();
            oInspector.setProperty("/error", "");
            this._syncExternalizedCount();

            if (!oFlow) {
                return;
            }

            const sSubTab = oInspector.getProperty("/activeSubTab") || "parameters";

            if (oTarget.target === "flow") {
                oInspector.setProperty("/title", oFlow.name || "Integration Flow");
                oInspector.setProperty("/badge", "Flow & Resources");
                oInspector.setProperty("/canDelete", false);
                oInspector.setProperty("/canAddAfter", true);
                if (sSubTab === "externalized") {
                    this._renderExternalizedParametersEditor(oFormBox, oFlow);
                } else {
                    this._renderFlowInspector(oFormBox, oFlow, sSubTab);
                }
                return;
            }

            if (oTarget.target === "sender" || oTarget.target === "receiver") {
                const sDir = oTarget.target === "sender" ? "Sender" : "Receiver";
                const oAdapter = oFlow[oTarget.target];
                oInspector.setProperty("/title", `${sDir}: ${oAdapter?.config?.system || oAdapter?.type || "Not set"}`);
                oInspector.setProperty("/badge", `${sDir} Adapter (${oAdapter?.type || "None"})`);
                oInspector.setProperty("/canDelete", false);
                oInspector.setProperty("/canAddAfter", oTarget.target === "sender");
                if (sSubTab === "externalized") {
                    this._renderExternalizedParametersEditor(oFormBox, oFlow);
                } else {
                    this._renderAdapterInspector(oFormBox, oFlow, oTarget.target, sDir, sBpmnId, sSubTab);
                }
                return;
            }

            if (oTarget.target === "subProcess" || oTarget.target === "exceptionSubprocess") {
                const bEx = oTarget.target === "exceptionSubprocess";
                const oContainer = bEx
                    ? oFlow.exceptionSubprocesses?.[oTarget.exIndex]
                    : oFlow.subProcesses?.[oTarget.subIndex];
                if (!oContainer) {
                    oInspector.setProperty("/visible", false);
                    return;
                }
                oInspector.setProperty("/title", `${oContainer.name || oContainer.id}`);
                oInspector.setProperty("/badge", bEx ? "Exception Subprocess" : "Local Process");
                oInspector.setProperty("/canDelete", false);
                oInspector.setProperty("/canAddAfter", false);
                if (sSubTab === "externalized") {
                    this._renderExternalizedParametersEditor(oFormBox, oFlow);
                } else {
                    this._renderContainerInspector(oFormBox, oContainer);
                }
                return;
            }

            const oScope = this._resolveTargetScope(oFlow, oTarget);
            const oComp = oScope?.component;
            if (!oComp) {
                oInspector.setProperty("/visible", false);
                return;
            }

            const sDisplayName = oComp.config?.name || oComp.name || oComp.id;
            const sTypeHeading = oComp.type === "HttpCall" ? "ExternalCall" : oComp.type;
            oInspector.setProperty("/title", `${sTypeHeading}: ${sDisplayName}`);
            oInspector.setProperty("/badge", oComp.type);
            oInspector.setProperty("/canDelete", true);
            oInspector.setProperty("/canAddAfter", true);
            if (sSubTab === "externalized") {
                this._renderExternalizedParametersEditor(oFormBox, oFlow);
            } else {
                this._renderComponentInspector(oFormBox, oFlow, oScope, oComp, sSubTab);
            }
        },

        _addInspectorField: function (oParent, sLabel, oControl, sHint, bRequired, oExtMeta) {
            const oRow = new VBox({ width: "100%" }).addStyleClass("inspectorFormGroup");
            const oHeader = new HBox({
                justifyContent: "SpaceBetween",
                alignItems: "Center",
                width: "100%"
            }).addStyleClass("inspectorFieldHeader");

            oHeader.addItem(new Label({
                text: sLabel,
                required: Boolean(bRequired),
                wrapping: true
            }).addStyleClass("inspectorFieldLabel"));

            if (oExtMeta && oExtMeta.config && oExtMeta.key) {
                const bIsExternalized = Boolean(this._extractPlaceholderKey(oExtMeta.config[oExtMeta.key]));
                oHeader.addItem(new Button({
                    text: bIsExternalized ? "Externalized" : "Externalize",
                    icon: "sap-icon://chain-link",
                    type: "Transparent",
                    tooltip: bIsExternalized
                        ? "Click to revert placeholder back to literal value"
                        : "Convert this field into an externalized {{Parameter}} for environment configuration",
                    press: () => this._toggleExternalizeField(oExtMeta.config, oExtMeta.key, oExtMeta.scope)
                }).addStyleClass(bIsExternalized ? "externalizeBadge externalizeBadgeActive" : "externalizeBadge"));
            }

            oRow.addItem(oHeader);
            oRow.addItem(oControl);
            if (sHint) {
                oRow.addItem(new Text({ text: sHint }).addStyleClass("inspectorFieldHint"));
            }
            oParent.addItem(oRow);
            return oRow;
        },

        _renderExternalizedParametersEditor: function (oBox, oFlow) {
            const aRefs = this._collectExternalizedRefs(oFlow);
            if (!oFlow.externalizedParameters || typeof oFlow.externalizedParameters !== "object") {
                oFlow.externalizedParameters = {};
            }

            const oHeader = new HBox({
                justifyContent: "SpaceBetween",
                alignItems: "Center",
                width: "100%"
            });
            oHeader.addItem(new Title({
                text: `Externalized Parameters (${aRefs.length})`,
                level: "H6"
            }));
            oHeader.addItem(new Button({
                text: "Add Parameter",
                icon: "sap-icon://add",
                type: "Transparent",
                press: () => {
                    const sNewKey = `PARAM_${aRefs.length + 1}`;
                    oFlow.externalizedParameters[sNewKey] = "";
                    this._markInspectorDirty();
                    this._populateInspector(
                        this.getView().getModel("inspector").getProperty("/selectedBpmnId"),
                        this._oActiveTarget
                    );
                }
            }));
            oBox.addItem(oHeader);

            oBox.addItem(new Text({
                text: "Use {{ParamName}} in any field (or click Externalize next to a field) to define environment-specific CPI parameters.",
                wrapping: true
            }).addStyleClass("inspectorFieldHint sapUiTinyMarginBottom"));

            if (!aRefs.length) {
                oBox.addItem(new MessageStrip({
                    text: "No externalized parameters yet. Click Externalize on any field in Parameters or Adapter to create one.",
                    type: "Information",
                    showIcon: true
                }));
                return;
            }

            aRefs.forEach((oEntry) => {
                const oCard = new VBox({ width: "100%" }).addStyleClass("inspectorListRow");
                const oTop = new HBox({
                    width: "100%",
                    justifyContent: "SpaceBetween",
                    alignItems: "Center"
                });

                const sOrigKey = oEntry.key;
                oTop.addItem(new Input({
                    width: "75%",
                    value: sOrigKey,
                    placeholder: "Parameter Key",
                    change: (e) => {
                        const sNewKey = e.getParameter("value").trim().replace(/^\{\{|\}\}$/g, "");
                        if (!sNewKey || sNewKey === sOrigKey) {
                            e.getSource().setValue(sOrigKey);
                            return;
                        }
                        const sVal = oFlow.externalizedParameters[sOrigKey] ?? oEntry.defaultValue ?? "";
                        delete oFlow.externalizedParameters[sOrigKey];
                        oFlow.externalizedParameters[sNewKey] = sVal;
                        oEntry.refs.forEach((r) => {
                            r.owner[r.propKey] = `{{${sNewKey}}}`;
                        });
                        this._markInspectorDirty();
                        this._populateInspector(
                            this.getView().getModel("inspector").getProperty("/selectedBpmnId"),
                            this._oActiveTarget
                        );
                    }
                }));

                oTop.addItem(new Button({
                    icon: oEntry.refs.length ? "sap-icon://undo" : "sap-icon://delete",
                    type: "Transparent",
                    tooltip: oEntry.refs.length ? "Inline value back into referenced fields" : "Remove unused parameter",
                    press: () => {
                        const sVal = oFlow.externalizedParameters[sOrigKey] ?? "";
                        oEntry.refs.forEach((r) => {
                            r.owner[r.propKey] = sVal;
                        });
                        delete oFlow.externalizedParameters[sOrigKey];
                        this._markInspectorDirty();
                        this._populateInspector(
                            this.getView().getModel("inspector").getProperty("/selectedBpmnId"),
                            this._oActiveTarget
                        );
                    }
                }));

                oCard.addItem(oTop);
                oCard.addItem(new Input({
                    width: "100%",
                    value: oEntry.defaultValue === undefined ? "" : String(oEntry.defaultValue),
                    placeholder: "Default / configured value",
                    liveChange: (e) => {
                        oFlow.externalizedParameters[sOrigKey] = e.getParameter("value");
                        this._markInspectorDirty();
                    }
                }).addStyleClass("sapUiTinyMarginTop"));

                if (oEntry.refs.length) {
                    oCard.addItem(new Text({
                        text: `Used by: ${oEntry.refs.map(r => r.location).join(", ")}`,
                        wrapping: true
                    }).addStyleClass("inspectorFieldHint"));
                }
                oBox.addItem(oCard);
            });
        },

        _renderFlowInspector: function (oBox, oFlow, sSubTab) {
            if (sSubTab === "headersAuth" || sSubTab === "parameters") {
                this._renderResourcesEditor(oBox, oFlow);
                return;
            }

            this._addInspectorField(
                oBox,
                "Integration Flow Name",
                new Input({
                    width: "100%",
                    value: oFlow.name || "",
                    liveChange: (oEvent) => {
                        oFlow.name = oEvent.getParameter("value");
                        this._markInspectorDirty();
                    }
                }),
                "Start with a letter or _; use letters, digits, spaces, _, ., or - (do not end with .).",
                true
            );

            this._addInspectorField(
                oBox,
                "Description",
                new Input({
                    width: "100%",
                    value: oFlow.description || "",
                    liveChange: (oEvent) => {
                        oFlow.description = oEvent.getParameter("value");
                        this._markInspectorDirty();
                    }
                })
            );

            this._addInspectorField(
                oBox,
                "Start Event Label",
                new Input({
                    width: "100%",
                    value: oFlow.startEventName || "Start",
                    liveChange: (oEvent) => {
                        oFlow.startEventName = oEvent.getParameter("value");
                        this._markInspectorDirty();
                    }
                })
            );

            this._addInspectorField(
                oBox,
                "End Event Label",
                new Input({
                    width: "100%",
                    value: oFlow.endEventName || "End",
                    liveChange: (oEvent) => {
                        oFlow.endEventName = oEvent.getParameter("value");
                        this._markInspectorDirty();
                    }
                })
            );

            this._renderResourcesEditor(oBox, oFlow);
        },

        _renderResourcesEditor: function (oBox, oFlow) {
            const aResources = oFlow.resources || (oFlow.resources = []);
            const oHeader = new HBox({
                justifyContent: "SpaceBetween",
                alignItems: "Center",
                width: "100%"
            }).addStyleClass("sapUiSmallMarginTop");
            oHeader.addItem(new Title({ text: `Scripts & Resources (${aResources.length})`, level: "H6" }));
            oHeader.addItem(new Button({
                text: "Add Resource",
                icon: "sap-icon://add",
                type: "Transparent",
                press: () => {
                    const sDefaultName = `script_${aResources.length + 1}.groovy`;
                    aResources.push({
                        name: sDefaultName,
                        type: "groovy",
                        content: "import com.sap.gateway.ip.core.customdev.util.Message\n\ndef Message processData(Message message) {\n    return message\n}\n"
                    });
                    this._markInspectorDirty();
                    this._populateInspector("Participant_Process_1", this._oActiveTarget);
                }
            }));
            oBox.addItem(oHeader);

            aResources.forEach((oRes, iIdx) => {
                const oCard = new VBox({ width: "100%" }).addStyleClass("inspectorListRow");
                const oTop = new HBox({ width: "100%", alignItems: "Center", wrap: "Wrap" });

                oTop.addItem(new Input({
                    width: "16rem",
                    value: oRes.name || "",
                    placeholder: "e.g. transform.groovy",
                    liveChange: (oEvent) => {
                        oRes.name = oEvent.getParameter("value");
                        this._markInspectorDirty();
                    }
                }).addStyleClass("sapUiTinyMarginEnd"));

                const oTypeCombo = new ComboBox({
                    width: "9rem",
                    value: oRes.type || "groovy",
                    selectedKey: oRes.type || "groovy",
                    change: (oEvent) => {
                        oRes.type = oEvent.getSource().getValue();
                        this._markInspectorDirty();
                    }
                });
                RESOURCE_TYPES.forEach(sType => oTypeCombo.addItem(new ListItem({ key: sType, text: sType })));
                oTop.addItem(oTypeCombo.addStyleClass("sapUiTinyMarginEnd"));

                oTop.addItem(new Button({
                    icon: "sap-icon://delete",
                    type: "Transparent",
                    tooltip: "Remove resource",
                    press: () => {
                        aResources.splice(iIdx, 1);
                        this._markInspectorDirty();
                        this._populateInspector("Participant_Process_1", this._oActiveTarget);
                    }
                }));

                oCard.addItem(oTop);
                oCard.addItem(new TextArea({
                    width: "100%",
                    rows: 6,
                    value: oRes.content || "",
                    growing: true,
                    growingMaxLines: 16,
                    liveChange: (oEvent) => {
                        oRes.content = oEvent.getParameter("value");
                        this._markInspectorDirty();
                    }
                }).addStyleClass("inspectorCodeArea sapUiTinyMarginTop"));
                oBox.addItem(oCard);
            });
        },

        _renderContainerInspector: function (oBox, oContainer) {
            this._addInspectorField(oBox, "Identifier", new Text({ text: oContainer.id || "" }));
            this._addInspectorField(
                oBox,
                "Process Name",
                new Input({
                    width: "100%",
                    value: oContainer.name || "",
                    liveChange: (oEvent) => {
                        oContainer.name = oEvent.getParameter("value");
                        this._markInspectorDirty();
                    }
                }),
                "",
                true
            );

            const aSteps = oContainer.components || [];
            if (aSteps.length) {
                oBox.addItem(new Title({ text: "Contained Steps", level: "H6" }).addStyleClass("sapUiSmallMarginTop"));
                aSteps.forEach((oStep) => {
                    const oEntry = Object.values(this._oNodeMap || {}).find(e => e.id === oStep.id && e.bpmnId);
                    oBox.addItem(new Button({
                        text: `${oStep.config?.name || oStep.name || oStep.id} (${oStep.type})`,
                        type: "Transparent",
                        icon: "sap-icon://navigation-right-arrow",
                        enabled: Boolean(oEntry),
                        press: () => {
                            if (oEntry) {
                                IflowViewer.setSelectedNode(oEntry.bpmnId);
                                this._onDiagramNodeSelect(oEntry.bpmnId);
                            }
                        }
                    }));
                });
            }
        },

        _renderAdapterInspector: function (oBox, oFlow, sRole, sDir, sBpmnId, sSubTab) {
            const oAdapterMap = this._oEditorSchema?.adapters || {};
            const aChoices = Object.keys(oAdapterMap).filter(sType => Boolean(oAdapterMap[sType]?.[sDir]));
            const oCurrent = oFlow[sRole];

            if (sSubTab === "general" || sSubTab === "adapter") {
                const oTypeCombo = new ComboBox({
                    width: "100%",
                    selectedKey: oCurrent?.type || (sRole === "receiver" ? "__none__" : ""),
                    value: oCurrent?.type || (sRole === "receiver" ? "None (Synchronous)" : ""),
                    selectionChange: (oEvent) => {
                        const sNewType = oEvent.getParameter("selectedItem")?.getKey();
                        if (!sNewType) {
                            return;
                        }
                        if (sNewType === "__none__") {
                            oFlow.receiver = null;
                        } else {
                            const oMeta = oAdapterMap[sNewType]?.[sDir];
                            const oNextConfig = Object.assign({}, oMeta?.example || {}, oFlow[sRole]?.config || {});
                            oFlow[sRole] = { type: sNewType, config: oNextConfig };
                        }
                        this._markInspectorDirty();
                        this._populateInspector(sBpmnId, this._oActiveTarget);
                    }
                });

                if (sRole === "receiver") {
                    oTypeCombo.addItem(new ListItem({ key: "__none__", text: "None (Synchronous)" }));
                }
                aChoices.forEach(sType => oTypeCombo.addItem(new ListItem({ key: sType, text: sType })));

                this._addInspectorField(oBox, `${sDir} Adapter Type`, oTypeCombo, "", sRole === "sender");
            }

            if (!oFlow[sRole]) {
                oBox.addItem(new MessageStrip({
                    text: "No receiver adapter configured (synchronous response to sender).",
                    type: "Information",
                    showIcon: true
                }));
                return;
            }

            if (!oFlow[sRole].config || typeof oFlow[sRole].config !== "object") {
                oFlow[sRole].config = {};
            }
            const oSchema = oAdapterMap[oFlow[sRole].type]?.[sDir];
            this._renderDynamicConfigFields(oBox, oFlow[sRole].config, oSchema, sDir, null, sSubTab);
        },

        _renderComponentInspector: function (oBox, oFlow, oScope, oComp, sSubTab) {
            if (!oComp.config || typeof oComp.config !== "object") {
                oComp.config = {};
            }

            const sCompScopeLabel = oComp.config.name || oComp.id;
            const oCompSchema = this._oEditorSchema?.components?.[oComp.type];
            const aHandledKeys = new Set(["name"]);

            if (sSubTab === "general") {
                this._addInspectorField(oBox, "Step ID", new Text({ text: oComp.id || "" }));
                this._addInspectorField(oBox, "Component Type", new Text({ text: oComp.type || "" }));
                this._addInspectorField(
                    oBox,
                    "Step Name",
                    new Input({
                        width: "100%",
                        value: oComp.config.name || oComp.name || "",
                        liveChange: (oEvent) => {
                            oComp.config.name = oEvent.getParameter("value");
                            this._markInspectorDirty();
                        }
                    }),
                    "Display name shown inside the CPI diagram.",
                    true
                );
                this._renderDynamicConfigFields(oBox, oComp.config, oCompSchema, sCompScopeLabel, aHandledKeys, sSubTab);
                return;
            }

            if (oComp.type === "ContentModifier") {
                if (sSubTab === "headersAuth") {
                    this._renderContentModifierEntries(oBox, oComp);
                    aHandledKeys.add("headers");
                    aHandledKeys.add("properties");
                    aHandledKeys.add("wrapContent");
                    aHandledKeys.add("body");
                    aHandledKeys.add("bodyType");
                } else {
                    this._renderContentModifierFields(oBox, oComp, aHandledKeys);
                }
            } else if (oComp.type === "Router" && sSubTab === "parameters") {
                this._renderRouterFields(oBox, oScope, oComp, aHandledKeys);
            } else {
                aHandledKeys.add("headers");
                aHandledKeys.add("properties");
            }

            this._renderDynamicConfigFields(oBox, oComp.config, oCompSchema, sCompScopeLabel, aHandledKeys, sSubTab);
            if (sSubTab === "parameters" || sSubTab === "headersAuth") {
                this._renderLinkedResourceEditor(oBox, oFlow, oComp);
            }
        },

        _renderContentModifierEntries: function (oBox, oComp) {
            const aDummy = new Set();
            this._renderContentModifierFields(oBox, oComp, aDummy, true);
        },

        _renderContentModifierFields: function (oBox, oComp, aHandledKeys, bOnlyEntries) {
            aHandledKeys.add("headers");
            aHandledKeys.add("properties");
            aHandledKeys.add("wrapContent");
            aHandledKeys.add("body");
            aHandledKeys.add("bodyType");

            const renderEntryList = (sKey, sTitle) => {
                if (!Array.isArray(oComp.config[sKey])) {
                    oComp.config[sKey] = [];
                }
                const aList = oComp.config[sKey];
                const oHeader = new HBox({
                    justifyContent: "SpaceBetween",
                    alignItems: "Center",
                    width: "100%"
                }).addStyleClass("sapUiSmallMarginTop");
                oHeader.addItem(new Title({ text: `${sTitle} (${aList.length})`, level: "H6" }));
                oHeader.addItem(new Button({
                    text: "Add Row",
                    icon: "sap-icon://add",
                    type: "Transparent",
                    press: () => {
                        aList.push({
                            name: "",
                            type: "constant",
                            dataType: "java.lang.String",
                            value: ""
                        });
                        this._markInspectorDirty();
                        this._populateInspector(
                            this.getView().getModel("inspector").getProperty("/selectedBpmnId"),
                            this._oActiveTarget
                        );
                    }
                }));
                oBox.addItem(oHeader);

                aList.forEach((oEntry, iIdx) => {
                    const sActionKey = Object.prototype.hasOwnProperty.call(oEntry, "action") ? "action" : "type";
                    const oRow = new HBox({ width: "100%", alignItems: "Center", wrap: "Wrap" })
                        .addStyleClass("inspectorListRow");
                    oRow.addItem(new Input({
                        width: "8.5rem",
                        value: oEntry.name || "",
                        placeholder: "Name",
                        liveChange: (e) => {
                            oEntry.name = e.getParameter("value");
                            this._markInspectorDirty();
                        }
                    }));

                    const oTypeBox = new ComboBox({
                        width: "7rem",
                        value: oEntry[sActionKey] || "constant",
                        selectedKey: oEntry[sActionKey] || "constant",
                        change: (e) => {
                            oEntry[sActionKey] = e.getSource().getValue();
                            this._markInspectorDirty();
                        }
                    });
                    ["constant", "expression", "xpath", "header", "property"].forEach(sOpt => {
                        oTypeBox.addItem(new ListItem({ key: sOpt, text: sOpt }));
                    });
                    oRow.addItem(oTypeBox);

                    oRow.addItem(new Input({
                        width: "100%",
                        value: oEntry.value === undefined ? "" : String(oEntry.value),
                        placeholder: "Value / Expression",
                        liveChange: (e) => {
                            oEntry.value = e.getParameter("value");
                            this._markInspectorDirty();
                        }
                    }));

                    oRow.addItem(new Button({
                        icon: "sap-icon://delete",
                        type: "Transparent",
                        tooltip: "Remove row",
                        press: () => {
                            aList.splice(iIdx, 1);
                            this._markInspectorDirty();
                            this._populateInspector(
                                this.getView().getModel("inspector").getProperty("/selectedBpmnId"),
                                this._oActiveTarget
                            );
                        }
                    }));
                    oBox.addItem(oRow);
                });
            };

            if (bOnlyEntries) {
                renderEntryList("headers", "Headers");
                renderEntryList("properties", "Exchange Properties");
                return;
            }

            const oBodyTypeCombo = new ComboBox({
                width: "100%",
                value: oComp.config.bodyType || "",
                selectedKey: oComp.config.bodyType || "",
                placeholder: "Omit unless modifying message body",
                change: (e) => {
                    const sVal = e.getSource().getValue().trim().toLowerCase();
                    if (!sVal) {
                        delete oComp.config.bodyType;
                    } else {
                        oComp.config.bodyType = sVal;
                    }
                    this._markInspectorDirty();
                }
            });
            ["constant", "expression"].forEach(t => oBodyTypeCombo.addItem(new ListItem({ key: t, text: t })));
            this._addInspectorField(oBox, "Body Type", oBodyTypeCombo);

            this._addInspectorField(
                oBox,
                "Message Body (wrapContent)",
                new TextArea({
                    width: "100%",
                    rows: 4,
                    growing: true,
                    growingMaxLines: 12,
                    value: oComp.config.wrapContent !== undefined
                        ? String(oComp.config.wrapContent)
                        : (oComp.config.body || ""),
                    liveChange: (e) => {
                        const sVal = e.getParameter("value");
                        delete oComp.config.body;
                        if (sVal) {
                            oComp.config.wrapContent = sVal;
                            if (!oComp.config.bodyType) {
                                oComp.config.bodyType = /\$\{/.test(sVal) ? "expression" : "constant";
                            }
                        } else {
                            delete oComp.config.wrapContent;
                            delete oComp.config.bodyType;
                        }
                        this._markInspectorDirty();
                    }
                }).addStyleClass("inspectorCodeArea"),
                "",
                false,
                { config: oComp.config, key: "wrapContent", scope: oComp.config.name || oComp.id }
            );
        },

        _collectScopeTargets: function (oScope, sExcludeId) {
            const aTargets = (oScope?.components || [])
                .filter(c => c.id && c.id !== sExcludeId)
                .map(c => ({ id: c.id, label: `${c.id} — ${c.config?.name || c.name || c.type}` }));
            if (oScope?.endId) {
                aTargets.push({
                    id: oScope.endId,
                    label: `${oScope.endId} — End`
                });
            }
            return aTargets;
        },

        _syncRouterConnections: function (oScope, sRouterId, oRouterConfig, aPrevTargets) {
            if (!oScope || !Array.isArray(oScope.connections)) {
                return;
            }
            const oPrevSet = new Set(aPrevTargets || []);
            oScope.connections = oScope.connections.filter(
                c => !(c.from === sRouterId && (oPrevSet.size === 0 || oPrevSet.has(c.to)))
            );
            const aNextTargets = [];
            (oRouterConfig.routes || []).forEach((r) => {
                if (r?.target) {
                    aNextTargets.push(r.target);
                }
            });
            if (oRouterConfig.defaultRoute?.target) {
                aNextTargets.push(oRouterConfig.defaultRoute.target);
            }
            const oSeen = new Set();
            aNextTargets.forEach((sTo) => {
                if (!oSeen.has(sTo)) {
                    oSeen.add(sTo);
                    oScope.connections.push({ from: sRouterId, to: sTo });
                }
            });
        },

        _getRouterTargets: function (oRouterConfig) {
            const aTargets = (oRouterConfig?.routes || []).map(r => r?.target).filter(Boolean);
            if (oRouterConfig?.defaultRoute?.target) {
                aTargets.push(oRouterConfig.defaultRoute.target);
            }
            return aTargets;
        },

        _renderRouterFields: function (oBox, oScope, oComp, aHandledKeys) {
            aHandledKeys.add("routes");
            aHandledKeys.add("defaultRoute");

            if (!Array.isArray(oComp.config.routes)) {
                oComp.config.routes = [];
            }
            if (!oComp.config.defaultRoute || typeof oComp.config.defaultRoute !== "object") {
                oComp.config.defaultRoute = { target: oScope?.endId || "EndEvent_2" };
            }

            const aChoices = this._collectScopeTargets(oScope, oComp.id);
            const makeTargetCombo = (sValue, fnOnChange) => {
                const oCombo = new ComboBox({
                    width: "100%",
                    selectedKey: sValue || "",
                    change: (e) => {
                        const oSrc = e.getSource();
                        fnOnChange((oSrc.getSelectedKey() || oSrc.getValue() || "").trim());
                    }
                });
                aChoices.forEach(t => oCombo.addItem(new ListItem({ key: t.id, text: t.label })));
                return oCombo;
            };

            const oHeader = new HBox({
                justifyContent: "SpaceBetween",
                alignItems: "Center",
                width: "100%"
            }).addStyleClass("sapUiSmallMarginTop");
            oHeader.addItem(new Title({ text: `Conditional Routes (${oComp.config.routes.length})`, level: "H6" }));
            oHeader.addItem(new Button({
                text: "Add Route",
                icon: "sap-icon://add",
                type: "Transparent",
                press: () => {
                    const aBefore = this._getRouterTargets(oComp.config);
                    oComp.config.routes.push({ condition: "${header.status} = 'OK'", target: oScope?.endId || "EndEvent_2" });
                    this._syncRouterConnections(oScope, oComp.id, oComp.config, aBefore);
                    this._markInspectorDirty();
                    this._populateInspector(
                        this.getView().getModel("inspector").getProperty("/selectedBpmnId"),
                        this._oActiveTarget
                    );
                }
            }));
            oBox.addItem(oHeader);

            oComp.config.routes.forEach((oRoute, iIdx) => {
                const oRow = new HBox({ width: "100%", alignItems: "Center", wrap: "Wrap" })
                    .addStyleClass("inspectorListRow");
                oRow.addItem(new Input({
                    width: "100%",
                    value: oRoute.condition || "",
                    placeholder: "Simple expression (use =, not ==)",
                    liveChange: (e) => {
                        oRoute.condition = e.getParameter("value");
                        this._markInspectorDirty();
                    }
                }).addStyleClass("sapUiTinyMarginEnd"));

                oRow.addItem(makeTargetCombo(oRoute.target, (sNewTarget) => {
                    const aBefore = this._getRouterTargets(oComp.config);
                    oRoute.target = sNewTarget;
                    this._syncRouterConnections(oScope, oComp.id, oComp.config, aBefore);
                    this._markInspectorDirty();
                }).addStyleClass("sapUiTinyMarginEnd"));

                oRow.addItem(new Button({
                    icon: "sap-icon://delete",
                    type: "Transparent",
                    tooltip: "Remove route",
                    press: () => {
                        const aBefore = this._getRouterTargets(oComp.config);
                        oComp.config.routes.splice(iIdx, 1);
                        this._syncRouterConnections(oScope, oComp.id, oComp.config, aBefore);
                        this._markInspectorDirty();
                        this._populateInspector(
                            this.getView().getModel("inspector").getProperty("/selectedBpmnId"),
                            this._oActiveTarget
                        );
                    }
                }));
                oBox.addItem(oRow);
            });

            this._addInspectorField(
                oBox,
                "Default Route Target",
                makeTargetCombo(oComp.config.defaultRoute.target, (sNewTarget) => {
                    const aBefore = this._getRouterTargets(oComp.config);
                    oComp.config.defaultRoute.target = sNewTarget;
                    this._syncRouterConnections(oScope, oComp.id, oComp.config, aBefore);
                    this._markInspectorDirty();
                }),
                "Connections to route targets sync automatically when changed.",
                true
            );
        },

        _renderLinkedResourceEditor: function (oBox, oFlow, oComp) {
            const sFileKey = ["scriptName", "mappingName", "xsd", "scriptFile", "xsltFile", "mappingFile", "xsdFile", "resourceName"]
                .find(k => typeof oComp.config[k] === "string" && oComp.config[k].trim());
            if (!sFileKey) {
                return;
            }
            const sRawRef = oComp.config[sFileKey].trim();
            const sBaseName = sRawRef.split("/").pop();
            const aResources = oFlow.resources || (oFlow.resources = []);
            const oRes = aResources.find(r => r.name === sRawRef || r.name === sBaseName);
            const oDefaultTypeByKey = {
                scriptName: "groovy",
                scriptFile: "groovy",
                mappingName: oComp.type === "XsltMapping" ? "xslt" : "mapping",
                xsltFile: "xslt",
                mappingFile: "mapping",
                xsd: "xsd",
                xsdFile: "xsd",
                resourceName: "groovy"
            };

            if (!oRes) {
                oBox.addItem(new Button({
                    text: `Create Linked Resource (${sBaseName})`,
                    icon: "sap-icon://add-document",
                    type: "Transparent",
                    press: () => {
                        aResources.push({
                            name: sBaseName,
                            type: oDefaultTypeByKey[sFileKey] || "groovy",
                            content: ""
                        });
                        this._markInspectorDirty();
                        this._populateInspector(
                            this.getView().getModel("inspector").getProperty("/selectedBpmnId"),
                            this._oActiveTarget
                        );
                    }
                }).addStyleClass("sapUiSmallMarginTop"));
                return;
            }

            this._addInspectorField(
                oBox,
                `Linked Resource Content (${oRes.name})`,
                new TextArea({
                    width: "100%",
                    rows: 8,
                    growing: true,
                    growingMaxLines: 20,
                    value: oRes.content || "",
                    liveChange: (e) => {
                        oRes.content = e.getParameter("value");
                        this._markInspectorDirty();
                    }
                }).addStyleClass("inspectorCodeArea")
            );
        },

        _fieldLabelForKey: function (sKey) {
            const oLabels = {
                url: "Endpoint URL",
                address: "Endpoint Path / Address",
                method: "HTTP Method",
                authentication: "Authentication",
                credentialName: "Credential Name",
                timeout: "Timeout (ms)",
                retryCount: "Retry Count",
                maxRetries: "Max Retries",
                allowedRequestHeaders: "Allowed Request Headers",
                allowedResponseHeaders: "Allowed Response Headers",
                allowedMethods: "Allowed HTTP Methods",
                channelName: "Channel Name",
                system: "Target System",
                scriptName: "Groovy Script File",
                mappingName: "Mapping File",
                userRole: "User Role",
                preventException: "Prevent Exception"
            };
            if (oLabels[sKey]) {
                return oLabels[sKey];
            }
            return sKey.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, c => c.toUpperCase());
        },

        _fieldTabForKey: function (sKey) {
            if (["name", "description", "system"].includes(sKey)) {
                return "general";
            }
            if ([
                "address", "channelName", "host", "port", "path", "destinationName",
                "queueName", "topic", "wsdlUrl", "soapAction", "directory",
                "fileName", "rfcDestination", "functionModule", "service", "entitySet"
            ].includes(sKey)) {
                return "adapter";
            }
            if ([
                "allowedMethods", "userRole", "allowedRequestHeaders",
                "allowedResponseHeaders", "privateKeyAlias"
            ].includes(sKey)) {
                return "headersAuth";
            }
            return "parameters";
        },

        _renderDynamicConfigFields: function (oBox, oConfig, oSchema, sFieldScope, aSkipKeys, sSubTab) {
            const aRequired = oSchema?.requiredProperties || [];
            const oOptional = oSchema?.optionalProperties || {};
            const aAllKeys = Array.from(new Set([
                ...aRequired,
                ...Object.keys(oOptional),
                ...Object.keys(oConfig || {})
            ])).filter(k => !(aSkipKeys && aSkipKeys.has(k)));

            const aKeys = sSubTab
                ? aAllKeys.filter((k) => {
                    const sBucket = this._fieldTabForKey(k);
                    if (sSubTab === "parameters") {
                        return sBucket === "parameters" || (k === "url");
                    }
                    if (sSubTab === "headersAuth") {
                        return sBucket === "headersAuth" || k === "authentication" || /credential/i.test(k);
                    }
                    if (sSubTab === "adapter") {
                        return sBucket === "adapter" || k === "url" || k === "system";
                    }
                    return sBucket === sSubTab;
                })
                : aAllKeys;

            if (!aKeys.length && sSubTab !== "general") {
                if (!oBox.getItems().length) {
                    oBox.addItem(new Text({
                        text: "No additional properties in this category for this step. Use the other tabs above to configure it.",
                        wrapping: true
                    }).addStyleClass("inspectorFieldHint"));
                }
                return;
            }

            const bTenantConfigured = Boolean(this._setupModel().getProperty("/cpi/configured"));
            const oPairRendered = new Set();

            const buildSingleField = (sKey, oContainer) => {
                const oOptMeta = oOptional[sKey];
                const vCurrent = oConfig[sKey];
                const bRequired = aRequired.includes(sKey);
                const sLabel = this._fieldLabelForKey(sKey);
                const sDescription = typeof oOptMeta === "object" ? (oOptMeta.description || "") : (typeof oOptMeta === "string" ? oOptMeta : "");
                const aEnum = oOptMeta?.options || oOptMeta?.enum || (sKey === "method" ? ["GET", "POST", "PUT", "DELETE", "PATCH"] : null);
                const sSchemaType = typeof oOptMeta === "object" ? oOptMeta.type : "";
                const sFieldToken = `${sFieldScope}.${sKey}`;
                const oExtMeta = { config: oConfig, key: sKey, scope: sFieldScope };

                if (sSchemaType === "boolean" || typeof vCurrent === "boolean" || /preventException|tls|csrf/i.test(sKey)) {
                    const oSwitch = new Switch({
                        state: Boolean(vCurrent === true || vCurrent === "true"),
                        customTextOn: "On",
                        customTextOff: "Off",
                        change: (e) => {
                            oConfig[sKey] = e.getParameter("state");
                            this._markInspectorDirty();
                        }
                    });
                    this._addInspectorField(oContainer, sLabel, oSwitch, sDescription, bRequired);
                    return;
                }

                if (Array.isArray(aEnum) && aEnum.length) {
                    const oCombo = new ComboBox({
                        width: "100%",
                        value: vCurrent === undefined ? "" : String(vCurrent),
                        selectedKey: vCurrent === undefined ? "" : String(vCurrent),
                        change: (e) => {
                            const sVal = e.getSource().getValue().trim();
                            if (sVal === "") {
                                delete oConfig[sKey];
                            } else {
                                oConfig[sKey] = sVal;
                            }
                            this._markInspectorDirty();
                        }
                    });
                    aEnum.forEach(sChoice => oCombo.addItem(new ListItem({ key: String(sChoice), text: String(sChoice) })));
                    this._addInspectorField(oContainer, sLabel, oCombo, sDescription, bRequired);
                    return;
                }

                if (/credential/i.test(sKey)) {
                    const oCombo = new ComboBox({
                        width: "100%",
                        value: vCurrent === undefined ? "" : String(vCurrent),
                        placeholder: bTenantConfigured ? "Select credential or {{Param}}" : "Type credential name or {{Param}}",
                        showSecondaryValues: true,
                        change: (e) => {
                            const sVal = e.getSource().getValue().trim();
                            if (sVal === "") {
                                delete oConfig[sKey];
                            } else {
                                oConfig[sKey] = sVal;
                            }
                            this._markInspectorDirty();
                        }
                    });
                    if (bTenantConfigured) {
                        const sKind = /oauth/i.test(String(oConfig.authentication || "")) ? "OAuth2ClientCredential" : "UserCredential";
                        this._loadSecurityMaterial(sKind, oCombo);
                    }
                    this._addInspectorField(oContainer, sLabel, oCombo, sDescription, bRequired, oExtMeta);
                    return;
                }

                if (typeof vCurrent === "object" && vCurrent !== null) {
                    const oArea = new TextArea({
                        width: "100%",
                        rows: 3,
                        growing: true,
                        growingMaxLines: 12,
                        value: JSON.stringify(vCurrent, null, 2),
                        liveChange: (e) => {
                            try {
                                const oParsed = JSON.parse(e.getParameter("value"));
                                oConfig[sKey] = oParsed;
                                this._invalidJsonFields.delete(sFieldToken);
                                e.getSource().setValueState("None");
                                if (!this._invalidJsonFields.size) {
                                    this.getView().getModel("inspector").setProperty("/error", "");
                                }
                                this._markInspectorDirty();
                            } catch (parseErr) {
                                this._invalidJsonFields.add(sFieldToken);
                                e.getSource().setValueState("Error");
                                this.getView().getModel("inspector").setProperty("/error", `Invalid JSON in "${sKey}": ${parseErr.message}`);
                            }
                        }
                    }).addStyleClass("inspectorCodeArea");
                    this._addInspectorField(oContainer, sLabel, oArea, sDescription || "JSON structure", bRequired);
                    return;
                }

                if (/url|script|body|query|sql|xsl|xsd|mapping|expression/i.test(sKey)) {
                    this._addInspectorField(
                        oContainer,
                        sLabel,
                        new TextArea({
                            width: "100%",
                            rows: sKey === "url" ? 2 : 3,
                            growing: true,
                            growingMaxLines: 10,
                            value: vCurrent === undefined ? "" : String(vCurrent),
                            liveChange: (e) => {
                                const sVal = e.getParameter("value");
                                if (sVal === "" && !bRequired) {
                                    delete oConfig[sKey];
                                } else {
                                    oConfig[sKey] = sVal;
                                }
                                this._markInspectorDirty();
                            }
                        }).addStyleClass(sKey === "url" ? "" : "inspectorCodeArea"),
                        sDescription,
                        bRequired,
                        oExtMeta
                    );
                    return;
                }

                const sHint = sDescription || (oOptMeta?.default !== undefined ? `Default: ${oOptMeta.default}` : "");
                this._addInspectorField(
                    oContainer,
                    sLabel,
                    new Input({
                        width: "100%",
                        value: vCurrent === undefined ? "" : String(vCurrent),
                        placeholder: oOptMeta?.default !== undefined ? String(oOptMeta.default) : "",
                        liveChange: (e) => {
                            const sVal = e.getParameter("value");
                            if (sVal === "" && !bRequired) {
                                delete oConfig[sKey];
                            } else if (sSchemaType === "number" && sVal.trim() !== "" && !Number.isNaN(Number(sVal))) {
                                oConfig[sKey] = Number(sVal);
                            } else {
                                oConfig[sKey] = sVal;
                            }
                            this._markInspectorDirty();
                        }
                    }),
                    sHint,
                    bRequired,
                    oExtMeta
                );
            };

            aKeys.forEach((sKey) => {
                if (oPairRendered.has(sKey)) {
                    return;
                }
                const sCompanion = sKey === "timeout"
                    ? ["retryCount", "maxRetries"].find(k => aKeys.includes(k))
                    : null;
                if (sCompanion && !oPairRendered.has(sCompanion)) {
                    oPairRendered.add(sKey);
                    oPairRendered.add(sCompanion);
                    const oPairBox = new HBox({ width: "100%" }).addStyleClass("inspectorPairRow");
                    const oLeft = new VBox().addStyleClass("inspectorPairCell");
                    const oRight = new VBox().addStyleClass("inspectorPairCell");
                    buildSingleField(sKey, oLeft);
                    buildSingleField(sCompanion, oRight);
                    oPairBox.addItem(oLeft);
                    oPairBox.addItem(oRight);
                    oBox.addItem(oPairBox);
                    return;
                }
                buildSingleField(sKey, oBox);
            });
        },

        onDiscardInspectorChanges: function () {
            if (!this._oGenerated) {
                return;
            }
            this._oWorkingFlowJson = JSON.parse(this._oGenerated.flowJson);
            this._invalidJsonFields = new Set();
            const oInspector = this.getView().getModel("inspector");
            oInspector.setProperty("/dirty", false);
            oInspector.setProperty("/error", "");
            this._syncExternalizedCount();
            const sSelected = oInspector.getProperty("/selectedBpmnId");
            if (sSelected && this._oNodeMap[sSelected]) {
                this._populateInspector(sSelected, this._oNodeMap[sSelected]);
            }
            MessageToast.show("Changes reset to last saved flow.");
        },

        onApplyInspectorChanges: async function () {
            if (!this._oWorkingFlowJson) {
                return;
            }
            if (this._invalidJsonFields && this._invalidJsonFields.size) {
                MessageBox.error("Fix invalid JSON fields in the Inspector before applying.");
                return;
            }
            const oInspector = this.getView().getModel("inspector");
            const sSelected = oInspector.getProperty("/selectedBpmnId");
            const oPreSnap = this._captureFlowSnapshot();
            oInspector.setProperty("/applying", true);
            oInspector.setProperty("/error", "");
            try {
                await this._recompileEditedFlow(
                    this._oWorkingFlowJson,
                    oPreSnap,
                    "Changes applied and flow recompiled.",
                    sSelected
                );
            } catch (error) {
                oInspector.setProperty("/error", error.message || "Compilation failed.");
            } finally {
                oInspector.setProperty("/applying", false);
            }
        },

        _recompileEditedFlow: async function (oNextFlowJson, oPreSnap, sToastMessage, sReselectBpmnId) {
            const sDraftPayload = JSON.stringify(oNextFlowJson);
            const aOldPending = this._oGenerated?.pendingCredentials || [];
            const aRetained = aOldPending.filter(sName => sDraftPayload.includes(sName));
            const sDraftId = aRetained.length ? (this._oGenerated?.draftId || null) : null;

            const oResult = await this._callAction("completeFlow", {
                draft: sDraftPayload,
                inputs: "{}",
                draftId: sDraftId
            });

            if (oPreSnap) {
                this._pushUndoSnapshot(oPreSnap);
            }

            this._applyCompiledFlowResult(oResult, {
                prompt: this._oGenerated?.prompt || this.byId("scenarioInput").getValue().trim(),
                imagesKey: this._oGenerated?.imagesKey || this._imagesKey(),
                draftId: sDraftId,
                resolutions: this._oGenerated?.resolutions || "{}",
                pendingCredentials: sDraftId ? aRetained : (oResult.pendingCredentials || []),
                dirty: true,
                reselectBpmnId: sReselectBpmnId,
                toast: sToastMessage
            });
        },

        _nextUniqueId: function (oFlow, sPrefix) {
            const oUsed = new Set(["StartEvent_2", "EndEvent_2", "Participant_Process_1", "Participant_1", "Participant_2"]);
            const collect = (aComps) => (aComps || []).forEach(c => c?.id && oUsed.add(c.id));
            collect(oFlow.components);
            (oFlow.subProcesses || []).forEach(s => {
                if (s?.id) {
                    oUsed.add(s.id);
                }
                collect(s?.components);
            });
            (oFlow.exceptionSubprocesses || []).forEach(ex => {
                if (ex?.id) {
                    oUsed.add(ex.id);
                }
                collect(ex?.components);
            });
            let iNum = 1;
            while (oUsed.has(`${sPrefix}_${iNum}`)) {
                iNum += 1;
            }
            return `${sPrefix}_${iNum}`;
        },

        onOpenAddStepDialog: async function () {
            if (!this._oWorkingFlowJson) {
                return;
            }
            await this._openAddStepDialog(this._topLevelStartToken());
        },

        onAddStepAfterSelected: async function () {
            if (!this._oWorkingFlowJson) {
                return;
            }
            const oTarget = this._oActiveTarget;
            let sAnchor = this._topLevelStartToken();
            if (oTarget?.target === "component" || oTarget?.target === "subComponent" || oTarget?.target === "exComponent") {
                sAnchor = oTarget.id;
            }
            await this._openAddStepDialog(sAnchor);
        },

        _topLevelStartToken: function () {
            return "sender";
        },

        _openAddStepDialog: async function (sDefaultAnchor) {
            const oSchema = await this._ensureEditorSchema();
            const oCompMap = oSchema?.components || {};
            const aTypes = Object.values(oCompMap);
            const aScopeComponents = this._getStepAnchorChoices(sDefaultAnchor);

            const oDialogModel = new JSONModel({
                type: aTypes[0]?.type || "ContentModifier",
                name: aTypes[0]?.displayName || "Content Modifier",
                afterId: sDefaultAnchor || "StartEvent_2"
            });

            const oTypeCombo = new ComboBox({
                width: "100%",
                selectedKey: "{/type}",
                selectionChange: (e) => {
                    const sKey = e.getParameter("selectedItem")?.getKey();
                    if (sKey && oCompMap[sKey]) {
                        oDialogModel.setProperty("/type", sKey);
                        oDialogModel.setProperty("/name", oCompMap[sKey].displayName || sKey);
                    }
                }
            });
            aTypes.forEach(c => oTypeCombo.addItem(new ListItem({
                key: c.type,
                text: `${c.displayName || c.type} (${c.type})`
            })));

            const oAnchorCombo = new ComboBox({
                width: "100%",
                selectedKey: "{/afterId}"
            });
            aScopeComponents.forEach(a => oAnchorCombo.addItem(new ListItem({ key: a.key, text: a.text })));

            const oBox = new VBox();
            oBox.addItem(new Label({ text: "Step Type", required: true }));
            oBox.addItem(oTypeCombo.addStyleClass("sapUiSmallMarginBottom"));
            oBox.addItem(new Label({ text: "Step Name", required: true }));
            oBox.addItem(new Input({ width: "100%", value: "{/name}" }).addStyleClass("sapUiSmallMarginBottom"));
            oBox.addItem(new Label({ text: "Insert After" }));
            oBox.addItem(oAnchorCombo);

            const oDialog = new Dialog({
                title: "Add Integration Step",
                contentWidth: "28rem",
                content: [oBox],
                beginButton: new Button({
                    text: "Add & Recompile",
                    type: "Emphasized",
                    press: async () => {
                        const sType = oTypeCombo.getSelectedKey() || oDialogModel.getProperty("/type");
                        const sName = (oDialogModel.getProperty("/name") || "").trim() || sType;
                        const sAfterId = oAnchorCombo.getSelectedKey() || oDialogModel.getProperty("/afterId") || "sender";
                        oDialog.setBusy(true);
                        try {
                            await this._insertStepAndRecompile(sType, sName, sAfterId);
                            oDialog.close();
                        } catch (error) {
                            MessageBox.error(error.message || "Unable to add step.");
                        } finally {
                            oDialog.setBusy(false);
                        }
                    }
                }),
                endButton: new Button({
                    text: "Cancel",
                    press: () => oDialog.close()
                }),
                afterClose: () => oDialog.destroy()
            });

            oDialog.addStyleClass("sapUiContentPadding");
            oDialog.setModel(oDialogModel);
            this.getView().addDependent(oDialog);
            oDialog.open();
        },

        _getStepAnchorChoices: function (sPreferredAnchor) {
            const oFlow = this._oWorkingFlowJson;
            const oActive = this._oActiveTarget;
            if (oActive && (oActive.target === "subComponent" || oActive.target === "exComponent")) {
                const oScope = this._resolveTargetScope(oFlow, oActive);
                const aList = [{ key: oScope.startId, text: "Subprocess Start" }];
                oScope.components.forEach(c => aList.push({
                    key: c.id,
                    text: `${c.config?.name || c.name || c.id} (${c.type})`
                }));
                return aList;
            }
            const sStartToken = this._topLevelStartToken();
            const aList = [{ key: sStartToken, text: "Start (Beginning of Process)" }];
            (oFlow?.components || []).forEach(c => {
                aList.push({ key: c.id, text: `${c.config?.name || c.name || c.id} (${c.type})` });
            });
            if (sPreferredAnchor && !aList.some(item => item.key === sPreferredAnchor)) {
                aList.unshift({ key: sPreferredAnchor, text: sPreferredAnchor });
            }
            return aList;
        },

        _insertStepAndRecompile: async function (sType, sName, sAfterId) {
            const oPreSnap = this._captureFlowSnapshot();
            const oNext = this._cloneJson(this._oWorkingFlowJson);
            const oSchema = this._oEditorSchema?.components?.[sType] || {};
            const sNewId = this._nextUniqueId(oNext, sType);
            const oDefaultConfig = Object.assign(this._cloneJson(oSchema.example || {}), { name: sName });

            // Ensure resource-backed steps start with a matching resource entry
            const aResources = oNext.resources || (oNext.resources = []);
            if (sType === "GroovyScript") {
                const sScript = `${sNewId}.groovy`;
                oDefaultConfig.scriptName = sScript;
                if (!aResources.some(r => r.name === sScript)) {
                    aResources.push({
                        name: sScript,
                        type: "groovy",
                        content: "import com.sap.gateway.ip.core.customdev.util.Message\n\ndef Message processData(Message message) {\n    return message\n}\n"
                    });
                }
            } else if (sType === "XsltMapping") {
                const sXsl = `${sNewId}.xsl`;
                oDefaultConfig.mappingName = sXsl;
                if (!aResources.some(r => r.name === sXsl)) {
                    aResources.push({
                        name: sXsl,
                        type: "xslt",
                        content: "<xsl:stylesheet version=\"1.0\" xmlns:xsl=\"http://www.w3.org/1999/XSL/Transform\">\n  <xsl:template match=\"/\">\n    <xsl:copy-of select=\".\"/>\n  </xsl:template>\n</xsl:stylesheet>\n"
                    });
                }
            }

            const oActive = this._oActiveTarget;
            const oScope = (oActive && (oActive.target === "subComponent" || oActive.target === "exComponent"))
                ? this._resolveTargetScope(oNext, oActive)
                : {
                    components: oNext.components || (oNext.components = []),
                    connections: oNext.connections || (oNext.connections = []),
                    hasConnections: true,
                    startId: "sender",
                    endId: oNext.receiver ? "receiver" : null
                };

            const iAnchorIdx = oScope.components.findIndex(c => c.id === sAfterId);
            const iInsertAt = sAfterId === oScope.startId ? 0 : (iAnchorIdx >= 0 ? iAnchorIdx + 1 : oScope.components.length);

            if (sType === "Router") {
                const sNextTarget = oScope.components[iInsertAt]?.id || oScope.endId || "";
                oDefaultConfig.routes = [];
                oDefaultConfig.defaultRoute = { target: sNextTarget };
            }

            const oNewStep = { id: sNewId, type: sType, config: oDefaultConfig };
            oScope.components.splice(iInsertAt, 0, oNewStep);

            if (oScope.hasConnections) {
                // Rewire sequence connections around inserted step
                const aOutgoing = oScope.connections.filter(c => c.from === sAfterId);
                if (aOutgoing.length) {
                    const sFirstNext = aOutgoing[0].to;
                    aOutgoing[0].to = sNewId;
                    if (sFirstNext) {
                        oScope.connections.push({ from: sNewId, to: sFirstNext });
                    }
                } else if (sAfterId !== "__start__") {
                    const sNextId = oScope.components[iInsertAt + 1]?.id || oScope.endId;
                    oScope.connections.push({ from: sAfterId, to: sNewId });
                    if (sNextId) {
                        oScope.connections.push({ from: sNewId, to: sNextId });
                    }
                }
            }

            await this._recompileEditedFlow(oNext, oPreSnap, `Added ${sName}.`, sNewId);
        },

        onDeleteSelectedStep: function () {
            const oTarget = this._oActiveTarget;
            if (!oTarget || !["component", "subComponent", "exComponent"].includes(oTarget.target)) {
                return;
            }
            const oTitle = this.getView().getModel("inspector").getProperty("/title") || oTarget.id;
            MessageBox.confirm(`Delete "${oTitle}" from the integration flow and reconnect surrounding steps?`, {
                onClose: async (sAction) => {
                    if (sAction !== MessageBox.Action.OK) {
                        return;
                    }
                    const oPreSnap = this._captureFlowSnapshot();
                    const oNext = this._cloneJson(this._oWorkingFlowJson);
                    const oScope = this._resolveTargetScope(oNext, oTarget);
                    if (!oScope) {
                        return;
                    }

                    const sDeletedId = oTarget.id;
                    const iIdx = oScope.components.findIndex(c => c.id === sDeletedId);
                    if (iIdx < 0) {
                        return;
                    }
                    oScope.components.splice(iIdx, 1);

                    if (oScope.hasConnections) {
                        const aOutgoing = oScope.connections.filter(c => c.from === sDeletedId).map(c => c.to);
                        const sBridgeTo = aOutgoing[0] || oScope.components[iIdx]?.id || oScope.endId;

                        const aUpdatedConns = oScope.connections
                            .filter(c => c.from !== sDeletedId && (sBridgeTo || c.to !== sDeletedId))
                            .map(c => c.to === sDeletedId ? Object.assign({}, c, { to: sBridgeTo }) : c);
                        oScope.connections.splice(0, oScope.connections.length, ...aUpdatedConns);
                    }

                    // Repair any Router references pointing to the deleted step
                    oScope.components.forEach((oComp) => {
                        if (oComp.type === "Router" && oComp.config) {
                            (oComp.config.routes || []).forEach((r) => {
                                if (r.target === sDeletedId) {
                                    r.target = sBridgeTo;
                                }
                            });
                            if (oComp.config.defaultRoute?.target === sDeletedId) {
                                oComp.config.defaultRoute.target = sBridgeTo;
                            }
                        }
                    });

                    try {
                        await this._recompileEditedFlow(oNext, oPreSnap, `Deleted "${oTitle}".`, "Participant_Process_1");
                    } catch (error) {
                        MessageBox.error(error.message || "Unable to remove step and recompile.");
                    }
                }
            });
        },

        // ------------------------------------------------------------
        // CAP service calls (actions/functions return JSON strings)
        // ------------------------------------------------------------

        _callAction: async function (sName, oBody) {
            const response = await fetch(`${this._serviceUrl}/${sName}`, {
                method: "POST",
                headers: { "Content-Type": "application/json", "Accept": "application/json" },
                body: JSON.stringify(oBody)
            });
            return this._parseResponse(response);
        },

        _callFunction: async function (sName, oParams) {
            const sArgs = Object.entries(oParams)
                .map(([k, v]) => `${k}='${encodeURIComponent(String(v).replace(/'/g, "''"))}'`)
                .join(",");
            const response = await fetch(`${this._serviceUrl}/${sName}(${sArgs})`, {
                headers: { "Accept": "application/json" }
            });
            return this._parseResponse(response);
        },

        _parseResponse: async function (response) {
            const sContentType = response.headers.get("Content-Type") || "";
            const oBody = sContentType.includes("application/json")
                ? await response.json()
                : { value: await response.text() };

            if (!response.ok) {
                throw new Error(oBody?.error?.message || oBody?.value || `HTTP ${response.status}`);
            }
            return JSON.parse(oBody.value);
        }

    });

});
