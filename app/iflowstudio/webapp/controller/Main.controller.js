sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/m/Dialog",
    "sap/m/Button",
    "sap/m/Label",
    "sap/m/Input",
    "sap/m/ComboBox",
    "sap/m/MessageStrip",
    "sap/m/RadioButton",
    "sap/m/RadioButtonGroup",
    "sap/m/VBox",
    "sap/m/Image",
    "sap/ui/core/ListItem",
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
    ComboBox,
    MessageStrip,
    RadioButton,
    RadioButtonGroup,
    VBox,
    Image,
    ListItem,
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

    return Controller.extend("iflowstudio.controller.Main", {

        onInit: function () {
            this._serviceUrl = "/cpi";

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
                    generating: false,
                    generated: false,
                    flowName: "",
                    generatedAt: "",
                    previewHtml: "",
                    generatedMessage: "",
                    generatedMessageType: "Success",
                    images: []
                }),
                "view"
            );

            this._loadSetupStatus(true);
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

            if (oDeployment.status === "STARTED") {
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

        onDeploy: async function () {

            const sPrompt =
                this.byId("scenarioInput").getValue().trim();

            if (!sPrompt) {
                MessageBox.warning("Please describe the integration scenario first.");
                return;
            }

            const oSetup = this._setupModel().getData();

            if (!oSetup.configured || !(oSetup.cpi && oSetup.cpi.configured)) {

                MessageBox.information(
                    !oSetup.configured
                        ? "Please configure an AI model first."
                        : "Please enter your CPI tenant details first. They are needed to deploy.",
                    { onClose: () => this.onOpenSetup() }
                );
                return;
            }

            try {

                // Reuse the generated flow only while the scenario is unchanged
                const oGenerated = this._currentGenerated();

                if (!oGenerated) {
                    // Nothing approved for this scenario yet: review it first, so
                    // credentials and endpoints are decided before anything is deployed
                    MessageToast.show("No generated flow for this scenario yet. Generating it for review first.");
                    await this._reviewAndDeploy(sPrompt);
                    return;
                }

                this._applyDeployment(
                    await this._postService("deployFlow", {
                        prompt: sPrompt,
                        packageId: oSetup.cpi.packageId || null,
                        flowJson: oGenerated.flowJson,
                        draftId: oGenerated.draftId,
                        resolutions: oGenerated.resolutions
                    })
                );

                this.byId("deployPanel").getDomRef()?.scrollIntoView({ behavior: "smooth" });

            } catch (error) {
                MessageBox.error(error.message);
            }
        },

        onFixAndRedeploy: async function () {

            try {

                this._applyDeployment(
                    await this._postService("fixAndRedeploy", {
                        deploymentId: this._deployModel().getProperty("/deploymentId")
                    })
                );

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
            oViewModel.setProperty("/generating", true);

            try {

                MessageToast.show("Generating integration flow...");

                const sImagesKey = this._imagesKey();
                const oResult = await this._callAction("draftFlow", {
                    prompt: sPrompt,
                    images: this._imagesPayload()
                });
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

            this.byId("deployPanel").getDomRef()?.scrollIntoView({ behavior: "smooth" });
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
            const oResult = await this._callAction("completeFlow", {
                draft: JSON.stringify(oDraftResult.draft),
                inputs: JSON.stringify(oValues),
                draftId: oDraftResult.draftId || null
            });

            // Download and deploy both ship exactly this flow instead of regenerating it
            this._oGenerated = {
                prompt: this._sDraftPrompt,
                imagesKey: this._sDraftImagesKey,
                flowJson: JSON.stringify(oResult.compilerJson),
                zipBase64: oResult.zipBase64,
                fileName: oResult.fileName,
                // Needed again at deploy time, when the credentials the
                // prompt defined are created (the passwords stay on the server)
                draftId: oDraftResult.draftId || null,
                resolutions: JSON.stringify(oResolutions || {}),
                pendingCredentials: oResult.pendingCredentials || []
            };

            // Server-side rearranged flow: { name, svg, snapshot, xml } (or null).
            // It is handed to the viewer before the page is updated, so the
            // element shows it as soon as it is put on the page.
            IflowViewer.setCurrentPreview(oResult.preview || null);

            const oViewModel = this.getView().getModel("view");
            this._previewSeq = (this._previewSeq || 0) + 1;
            oViewModel.setProperty("/generatedAt", new Date().toLocaleString());
            oViewModel.setProperty("/previewHtml", this._previewMarkup(oResult.preview));
            oViewModel.setProperty("/generated", true);

            const aPending = oResult.pendingCredentials || [];
            let sText = "Integration flow generated. Review the diagram, then press Download .zip to save it.";
            let sType = "Success";

            if (oResult.layoutArranged === false) {
                sText = `Integration flow generated, but its layout could not be rearranged: ${(oResult.layoutWarnings || []).join(" ")} The .zip still contains the flow.`;
                sType = "Warning";
            } else if (aPending.length) {
                sText = `Integration flow generated. Download the .zip when you are ready. It references ${aPending.join(", ")}, which only exists on the tenant after you deploy from here.`;
            }

            oViewModel.setProperty("/generatedMessage", sText);
            oViewModel.setProperty("/generatedMessageType", sType);
            MessageToast.show("Integration flow generated.");
        },

        // Places the <cpi-iflow-viewer> element. A new data-preview id on every
        // generation makes the core:HTML re-render the element, which then
        // adopts the preview set by IflowViewer.setCurrentPreview.
        _previewMarkup: function (oPreview) {
            if (!oPreview || !oPreview.svg) {
                return `<div class="flowPreviewEmpty">No diagram preview is available for this flow.</div>`;
            }
            return `<cpi-iflow-viewer data-preview="${this._previewSeq}"></cpi-iflow-viewer>`;
        },

        // The generated flow, only while the scenario is unchanged
        _currentGenerated: function () {
            const sPrompt = this.byId("scenarioInput").getValue().trim();

            return this._oGenerated && this._oGenerated.prompt === sPrompt &&
                this._oGenerated.imagesKey === this._imagesKey()
                ? this._oGenerated
                : null;
        },

        // Saves the generated, rearranged ZIP to the local computer on request
        onDownload: function () {

            const oGenerated = this._currentGenerated();

            if (!oGenerated) {
                MessageBox.warning("The scenario has changed since the flow was generated. Generate the flow again to download it.");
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
