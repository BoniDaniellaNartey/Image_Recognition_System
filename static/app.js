document.addEventListener("DOMContentLoaded", () => {
    "use strict";

    // =========================================
    // CONFIGURATION & API HELPERS
    // =========================================
    const API_BASE = ((window.APP_CONFIG && window.APP_CONFIG.apiBaseUrl) || "").replace(/\/+$/, "");
    let maxUploadMb = 10;
    const TARGET_CLIENT_MAX_BYTES = 2.4 * 1024 * 1024; // Keeps payloads safely below serverless 4.5 MB limits.

    function apiUrl(path) {
        if (!path) return API_BASE;
        if (/^https?:\/\//i.test(path)) return path;
        return `${API_BASE}${path.startsWith("/") ? path : `/${path}`}`;
    }

    function escapeHTML(value) {
        return String(value ?? "").replace(/[&<>"']/g, ch => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#039;",
        })[ch]);
    }

    function formatBytes(bytes) {
        const n = Number(bytes || 0);
        if (n < 1024) return `${n} B`;
        if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
        return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    }

    function formatConfidence(conf) {
        if (conf === null || conf === undefined || Number.isNaN(Number(conf))) {
            return "Not provided";
        }
        return `${(Number(conf) * 100).toFixed(1)}%`;
    }

    async function fetchJson(path, options = {}) {
        const controller = new AbortController();
        const timeoutMs = options.timeoutMs || 95000;
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        try {
            const response = await fetch(apiUrl(path), {
                ...options,
                signal: controller.signal,
            });
            let data = null;
            try {
                data = await response.json();
            } catch {
                if (!response.ok) {
                    throw new Error(`Request failed with HTTP ${response.status}.`);
                }
                throw new Error("The server returned an invalid JSON response.");
            }
            if (!response.ok) {
                throw new Error((data && data.detail) || `Request failed (HTTP ${response.status}).`);
            }
            return data;
        } catch (err) {
            if (err.name === "AbortError") {
                throw new Error("The request timed out. Please try again.");
            }
            throw err;
        } finally {
            clearTimeout(timer);
        }
    }

    // =========================================
    // TOASTS & CONFIRMATION / DETAIL MODALS
    // =========================================
    const toastContainer = document.getElementById("toast-container");

    function showToast(message, type = "info") {
        if (!toastContainer) return;
        const toast = document.createElement("div");
        toast.className = `toast ${type}`;
        toast.textContent = message;
        toastContainer.appendChild(toast);
        setTimeout(() => {
            toast.remove();
        }, 4200);
    }

    const detailModal = document.getElementById("detail-modal");
    const modalEyebrow = document.getElementById("modal-eyebrow");
    const modalTitle = document.getElementById("modal-title");
    const modalBody = document.getElementById("modal-body");
    const modalClose = document.getElementById("modal-close");

    function closeDetailModal() {
        if (detailModal) detailModal.hidden = true;
    }

    if (modalClose) modalClose.addEventListener("click", closeDetailModal);
    if (detailModal) {
        detailModal.addEventListener("click", e => {
            if (e.target === detailModal) closeDetailModal();
        });
    }

    const confirmModal = document.getElementById("confirm-modal");
    const confirmTitle = document.getElementById("confirm-title");
    const confirmMessage = document.getElementById("confirm-message");
    const confirmCancel = document.getElementById("confirm-cancel");
    const confirmAccept = document.getElementById("confirm-accept");
    let confirmResolver = null;

    function askConfirm(title, message, acceptLabel = "Confirm") {
        return new Promise(resolve => {
            confirmTitle.textContent = title;
            confirmMessage.textContent = message;
            confirmAccept.textContent = acceptLabel;
            confirmModal.hidden = false;
            confirmResolver = resolve;
        });
    }

    function resolveConfirm(result) {
        confirmModal.hidden = true;
        if (confirmResolver) {
            const fn = confirmResolver;
            confirmResolver = null;
            fn(result);
        }
    }

    if (confirmCancel) confirmCancel.addEventListener("click", () => resolveConfirm(false));
    if (confirmAccept) confirmAccept.addEventListener("click", () => resolveConfirm(true));
    if (confirmModal) {
        confirmModal.addEventListener("click", e => {
            if (e.target === confirmModal) resolveConfirm(false);
        });
    }

    document.addEventListener("keydown", e => {
        if (e.key === "Escape") {
            closeDetailModal();
            resolveConfirm(false);
            closeMobileSidebar();
        }
    });

    // =========================================
    // NAVIGATION & MOBILE DRAWER
    // =========================================
    const dateEl = document.getElementById("current-date");
    if (dateEl) {
        dateEl.textContent = new Date().toLocaleDateString(undefined, {
            weekday: "long",
            year: "numeric",
            month: "long",
            day: "numeric",
        });
    }

    const sidebar = document.getElementById("sidebar");
    const mobileOverlay = document.getElementById("mobile-overlay");
    const menuToggle = document.getElementById("menu-toggle");
    const sidebarClose = document.getElementById("sidebar-close");

    function openMobileSidebar() {
        sidebar.classList.add("open");
        mobileOverlay.hidden = false;
    }

    function closeMobileSidebar() {
        sidebar.classList.remove("open");
        mobileOverlay.hidden = true;
    }

    if (menuToggle) menuToggle.addEventListener("click", openMobileSidebar);
    if (sidebarClose) sidebarClose.addEventListener("click", closeMobileSidebar);
    if (mobileOverlay) mobileOverlay.addEventListener("click", closeMobileSidebar);

    const pages = document.querySelectorAll(".page");
    const navLinks = document.querySelectorAll(".nav-link");
    let currentPage = "dashboard";

    function showPage(pageName, options = {}) {
        if (currentPage === "predict" && pageName !== "predict") {
            stopCamera();
        }
        currentPage = pageName;
        pages.forEach(p => p.classList.toggle("active", p.id === pageName));
        navLinks.forEach(link => link.classList.toggle("active", link.dataset.page === pageName));
        closeMobileSidebar();

        if (pageName === "predict" && options.mode) {
            setPredictMode(options.mode);
        }
        if (pageName === "dashboard") loadDashboard();
        if (pageName === "history") loadHistory();
        if (pageName === "gallery") loadGallery();
        if (pageName === "analytics") loadAnalytics();
    }

    navLinks.forEach(link => {
        link.addEventListener("click", () => showPage(link.dataset.page));
    });

    document.querySelectorAll("[data-go]").forEach(btn => {
        btn.addEventListener("click", () => {
            showPage(btn.dataset.go, { mode: btn.dataset.predictMode });
        });
    });

    // =========================================
    // HEALTH & SYSTEM STATUS
    // =========================================
    async function checkSystemHealth() {
        const sbDot = document.getElementById("sidebar-status-dot");
        const sbText = document.getElementById("sidebar-status-text");
        const tbDot = document.getElementById("topbar-status-dot");
        const tbText = document.getElementById("topbar-status-text");
        const limitPill = document.getElementById("upload-limit-pill");

        try {
            const health = await fetchJson("/api/health", { timeoutMs: 12000 });
            if (health.max_upload_mb) {
                maxUploadMb = Number(health.max_upload_mb);
                if (limitPill) limitPill.textContent = `Max ${maxUploadMb} MB · Auto-optimised`;
            }
            if (health.model_configured) {
                sbDot.className = "status-dot";
                tbDot.className = "status-dot";
                sbText.textContent = "Model API Connected";
                tbText.textContent = "System Ready";
            } else {
                sbDot.className = "status-dot warn";
                tbDot.className = "status-dot warn";
                sbText.textContent = "Model Key Missing";
                tbText.textContent = "Model Config Required";
            }
        } catch {
            sbDot.className = "status-dot error";
            tbDot.className = "status-dot error";
            sbText.textContent = "Backend Unreachable";
            tbText.textContent = "Connection Error";
        }
    }

    // =========================================
    // BOUNDING BOX DRAWING (ASPECT-AWARE)
    // =========================================
    function drawDetectionBoxes(canvas, naturalWidth, naturalHeight, detections) {
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const cw = Math.max(1, Math.round(rect.width || naturalWidth || 640));
        const ch = Math.max(1, Math.round(rect.height || naturalHeight || 480));
        canvas.width = cw;
        canvas.height = ch;

        const ctx = canvas.getContext("2d");
        ctx.clearRect(0, 0, cw, ch);
        if (!detections || !detections.length || !naturalWidth || !naturalHeight) return;

        // Compute object-fit: contain offset so boxes match rendered image pixels precisely.
        const scale = Math.min(cw / naturalWidth, ch / naturalHeight);
        const drawW = naturalWidth * scale;
        const drawH = naturalHeight * scale;
        const offsetX = (cw - drawW) / 2;
        const offsetY = (ch - drawH) / 2;

        detections.forEach(item => {
            const box = item.box || item.bbox || item.xyxy;
            if (!Array.isArray(box) || box.length < 4) return;
            let [x1, y1, x2, y2] = box.map(Number);
            if (![x1, y1, x2, y2].every(Number.isFinite)) return;

            if (Math.max(Math.abs(x1), Math.abs(y1), Math.abs(x2), Math.abs(y2)) <= 1.5) {
                x1 *= naturalWidth;
                x2 *= naturalWidth;
                y1 *= naturalHeight;
                y2 *= naturalHeight;
            }

            const sx = offsetX + x1 * scale;
            const sy = offsetY + y1 * scale;
            const sw = Math.max(2, (x2 - x1) * scale);
            const sh = Math.max(2, (y2 - y1) * scale);

            ctx.lineWidth = 2.5;
            ctx.strokeStyle = "#16a34a";
            ctx.strokeRect(sx, sy, sw, sh);

            const confPart = item.confidence !== null && item.confidence !== undefined
                ? ` ${(Number(item.confidence) * 100).toFixed(1)}%`
                : "";
            const label = `${item.name || "Object"}${confPart}`;

            ctx.font = "700 12px 'DM Sans', Arial, sans-serif";
            const textW = ctx.measureText(label).width + 12;
            const labelH = 22;
            const labelY = sy >= labelH ? sy - labelH : sy;

            ctx.fillStyle = "#15803d";
            ctx.fillRect(sx, labelY, textW, labelH);
            ctx.fillStyle = "#ffffff";
            ctx.fillText(label, sx + 6, labelY + 15);
        });
    }

    // =========================================
    // CLIENT-SIDE IMAGE VALIDATION & COMPRESSION
    // =========================================
    const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
    const ALLOWED_IMAGE_EXT = /\.(jpe?g|png|webp)$/i;

    async function optimizeImageForUpload(file) {
        if (!file) throw new Error("Please select an image file.");
        const typeOk = ALLOWED_IMAGE_TYPES.has((file.type || "").toLowerCase()) || ALLOWED_IMAGE_EXT.test(file.name || "");
        if (!typeOk) {
            throw new Error("Unsupported file format. Please choose a JPG, JPEG, PNG, or WEBP image.");
        }
        if (file.size === 0) {
            throw new Error("The selected image file is empty.");
        }
        if (file.size > maxUploadMb * 1024 * 1024) {
            throw new Error(`The selected file (${formatBytes(file.size)}) exceeds the ${maxUploadMb} MB limit.`);
        }

        const bitmapUrl = URL.createObjectURL(file);
        try {
            const img = await new Promise((resolve, reject) => {
                const el = new Image();
                el.onload = () => resolve(el);
                el.onerror = () => reject(new Error("Could not read the selected image. It may be corrupted."));
                el.src = bitmapUrl;
            });

            const needsResize = Math.max(img.naturalWidth, img.naturalHeight) > 1600;
            const needsCompress = file.size > TARGET_CLIENT_MAX_BYTES;
            if (!needsResize && !needsCompress) {
                return { file, optimized: false, originalSize: file.size };
            }

            const ratio = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
            const targetW = Math.max(1, Math.round(img.naturalWidth * ratio));
            const targetH = Math.max(1, Math.round(img.naturalHeight * ratio));

            const offscreen = document.createElement("canvas");
            offscreen.width = targetW;
            offscreen.height = targetH;
            const ctx = offscreen.getContext("2d");
            ctx.drawImage(img, 0, 0, targetW, targetH);

            let quality = 0.88;
            let blob = await new Promise(res => offscreen.toBlob(res, "image/jpeg", quality));
            while (blob && blob.size > TARGET_CLIENT_MAX_BYTES && quality > 0.55) {
                quality -= 0.1;
                blob = await new Promise(res => offscreen.toBlob(res, "image/jpeg", quality));
            }
            if (!blob) return { file, optimized: false, originalSize: file.size };

            const baseName = (file.name || "image").replace(/\.[^.]+$/, "");
            const optimizedFile = new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
            return {
                file: optimizedFile,
                optimized: true,
                originalSize: file.size,
            };
        } finally {
            URL.revokeObjectURL(bitmapUrl);
        }
    }

    // =========================================
    // 1. DASHBOARD
    // =========================================
    async function loadDashboard() {
        try {
            const data = await fetchJson("/api/dashboard");
            const s = data.stats || {};
            document.getElementById("stat-total-predictions").textContent = s.total_predictions ?? 0;
            document.getElementById("stat-successful-recognitions").textContent = s.successful_recognitions ?? 0;
            document.getElementById("stat-objects-detected").textContent = s.objects_detected ?? 0;
            document.getElementById("stat-objects-not-detected").textContent = s.objects_not_detected ?? 0;
            document.getElementById("stat-images-uploaded").textContent = s.images_uploaded ?? 0;
            document.getElementById("stat-webcam-recognitions").textContent = s.webcam_recognitions ?? 0;

            const recentEl = document.getElementById("dashboard-recent-list");
            const items = data.recent_activity || [];
            if (!items.length) {
                recentEl.innerHTML = `<div class="empty-state"><p>No recognition activity recorded yet. Submit an image on the Predict page to begin.</p></div>`;
                return;
            }

            recentEl.innerHTML = items.map(item => {
                const detected = Boolean(item.detected);
                const resultText = detected
                    ? `Object detected${item.detected_classes && item.detected_classes.length ? `: ${item.detected_classes.join(", ")}` : ""}`
                    : "Object not detected";
                return `
                    <div class="recent-item">
                        <div class="recent-item-left">
                            <img class="thumb-img" src="${escapeHTML(apiUrl(item.image_url || ""))}" alt="${escapeHTML(item.filename)}" loading="lazy">
                            <div class="recent-item-info">
                                <strong>${escapeHTML(item.filename)}</strong>
                                <small>${escapeHTML(item.created_at)} · Source: ${escapeHTML(item.source)}</small>
                            </div>
                        </div>
                        <div class="recent-item-right">
                            <span class="table-result ${detected ? "detected" : "not-detected"}">${escapeHTML(resultText)}</span>
                            <button class="icon-btn" type="button" data-inspect-history="${item.id}">Details</button>
                        </div>
                    </div>
                `;
            }).join("");
        } catch (err) {
            showToast(err.message || "Could not load dashboard metrics.", "error");
        }
    }

    document.getElementById("refresh-dashboard")?.addEventListener("click", loadDashboard);
    document.getElementById("dashboard-recent-list")?.addEventListener("click", e => {
        const btn = e.target.closest("[data-inspect-history]");
        if (btn) openHistoryDetail(Number(btn.dataset.inspectHistory));
    });

    // =========================================
    // 2. PREDICT PAGE — SHARED RESULT RENDERER
    // =========================================
    function renderPredictionResult(data, mode = "upload") {
        const isWebcam = mode === "webcam";
        const container = document.getElementById(isWebcam ? "webcam-result-content" : "result-content");
        const badge = document.getElementById(isWebcam ? "webcam-result-badge" : "result-badge");
        if (!container || !badge) return;

        const detected = Boolean(data.detected);
        badge.textContent = detected ? "OBJECT DETECTED" : "OBJECT NOT DETECTED";
        badge.className = `result-badge ${detected ? "success" : "failure"}`;

        const detections = Array.isArray(data.detections) ? data.detections : [];
        const hasConf = data.confidence !== null && data.confidence !== undefined;
        const confPct = hasConf ? Math.max(0, Math.min(100, Number(data.confidence) * 100)) : null;

        const classesText = data.detected_classes && data.detected_classes.length
            ? data.detected_classes.join(", ")
            : "None";

        const inferenceMs = data.speed && data.speed.inference !== undefined
            ? `${Number(data.speed.inference).toFixed(1)} ms`
            : "—";

        const confSection = hasConf ? `
            <div class="confidence-box">
                <div class="confidence-label">
                    <span>Confidence Score</span>
                    <strong>${confPct.toFixed(1)}%</strong>
                </div>
                <div class="confidence-track">
                    <div class="confidence-fill" style="width:${confPct}%"></div>
                </div>
            </div>
        ` : `
            <div class="confidence-box">
                <div class="confidence-label">
                    <span>Confidence Score</span>
                    <strong>${detected ? "Not returned by model" : "N/A (No detections)"}</strong>
                </div>
            </div>
        `;

        const detectionsSection = detections.length ? `
            <div class="detection-list">
                <div class="detection-list-title">Detected Objects (${detections.length})</div>
                ${detections.map(d => `
                    <div class="detection-row">
                        <span><strong>${escapeHTML(d.name)}</strong></span>
                        <span>${escapeHTML(formatConfidence(d.confidence))}</span>
                    </div>
                `).join("")}
            </div>
        ` : "";

        container.innerHTML = `
            <div class="empty-result-icon" style="background:${detected ? "var(--green-light)" : "var(--amber-light)"};color:${detected ? "var(--green)" : "var(--amber)"};">
                ${detected ? "✓" : "—"}
            </div>
            <h3>${detected ? "Recognition Completed — Object Detected" : "Recognition Completed — Object Not Detected"}</h3>
            <p>${escapeHTML(data.message || "")}</p>

            ${confSection}
            ${detectionsSection}

            <div class="result-meta-grid">
                <div class="result-meta-item">
                    <span>Predicted Classes</span>
                    <strong>${escapeHTML(classesText)}</strong>
                </div>
                <div class="result-meta-item">
                    <span>Source</span>
                    <strong style="text-transform:capitalize;">${escapeHTML(data.source || mode)}</strong>
                </div>
                <div class="result-meta-item">
                    <span>Inference Time</span>
                    <strong>${escapeHTML(inferenceMs)}</strong>
                </div>
                <div class="result-meta-item">
                    <span>Timestamp (UTC)</span>
                    <strong>${escapeHTML(data.created_at || "")}</strong>
                </div>
            </div>
        `;
    }

    function renderWaitingOrError(mode, state, title, message) {
        const isWebcam = mode === "webcam";
        const container = document.getElementById(isWebcam ? "webcam-result-content" : "result-content");
        const badge = document.getElementById(isWebcam ? "webcam-result-badge" : "result-badge");
        if (!container || !badge) return;

        if (state === "error") {
            badge.textContent = "RECOGNITION FAILED";
            badge.className = "result-badge error";
        } else if (state === "loading") {
            badge.textContent = "ANALYSING...";
            badge.className = "result-badge";
        } else {
            badge.textContent = "WAITING";
            badge.className = "result-badge";
        }

        container.innerHTML = `
            <div class="empty-result-icon" style="${state === "error" ? "background:var(--red-light);color:var(--red);" : ""}">
                ${state === "error" ? "!" : "◎"}
            </div>
            <h3>${escapeHTML(title)}</h3>
            <p>${escapeHTML(message)}</p>
        `;
    }

    // =========================================
    // 2A. PREDICT — IMAGE UPLOAD
    // =========================================
    const modeButtons = document.querySelectorAll(".mode-button");
    const uploadPanel = document.getElementById("upload-panel");
    const webcamPanel = document.getElementById("webcam-panel");

    function setPredictMode(mode) {
        modeButtons.forEach(btn => {
            const active = btn.dataset.mode === mode;
            btn.classList.toggle("active", active);
            btn.setAttribute("aria-selected", active ? "true" : "false");
        });
        uploadPanel.hidden = mode !== "upload";
        webcamPanel.hidden = mode !== "webcam";
        if (mode !== "webcam") {
            stopCamera();
        }
    }

    modeButtons.forEach(btn => {
        btn.addEventListener("click", () => setPredictMode(btn.dataset.mode));
    });

    const uploadArea = document.getElementById("upload-area");
    const imageInput = document.getElementById("image-input");
    const imagePreview = document.getElementById("image-preview");
    const previewImage = document.getElementById("preview-image");
    const previewOverlay = document.getElementById("preview-overlay");
    const previewFilename = document.getElementById("preview-filename");
    const previewFilesize = document.getElementById("preview-filesize");
    const changeImageBtn = document.getElementById("change-image");
    const removeImageBtn = document.getElementById("remove-image");
    const uploadPredictBtn = document.getElementById("upload-predict-button");
    const uploadSpinner = document.getElementById("upload-spinner");
    const uploadPredictLabel = document.getElementById("upload-predict-label");
    const uploadErrorBanner = document.getElementById("upload-error-banner");
    const uploadInfoBanner = document.getElementById("upload-info-banner");

    let selectedUploadFile = null;
    let selectedPreviewUrl = null;
    let lastUploadDetections = [];

    function setUploadAlerts({ error = "", info = "" }) {
        uploadErrorBanner.hidden = !error;
        uploadErrorBanner.textContent = error;
        uploadInfoBanner.hidden = !info;
        uploadInfoBanner.textContent = info;
    }

    async function handleUploadSelection(rawFile) {
        setUploadAlerts({});
        if (!rawFile) return;

        try {
            const { file, optimized, originalSize } = await optimizeImageForUpload(rawFile);
            selectedUploadFile = file;
            lastUploadDetections = [];

            if (selectedPreviewUrl) URL.revokeObjectURL(selectedPreviewUrl);
            selectedPreviewUrl = URL.createObjectURL(file);

            previewImage.src = selectedPreviewUrl;
            previewImage.onload = () => {
                drawDetectionBoxes(previewOverlay, previewImage.naturalWidth, previewImage.naturalHeight, []);
            };
            previewFilename.textContent = file.name;
            previewFilesize.textContent = formatBytes(file.size);
            imagePreview.hidden = false;
            uploadArea.hidden = true;
            uploadPredictBtn.disabled = false;

            if (optimized) {
                setUploadAlerts({
                    info: `Large image automatically optimised from ${formatBytes(originalSize)} to ${formatBytes(file.size)} for fast upload.`,
                });
            }
            renderWaitingOrError("upload", "waiting", "Ready for recognition", "Click Recognise Image to analyse this image.");
        } catch (err) {
            setUploadAlerts({ error: err.message });
            showToast(err.message, "error");
        }
    }

    function clearUploadSelection() {
        selectedUploadFile = null;
        lastUploadDetections = [];
        imageInput.value = "";
        if (selectedPreviewUrl) {
            URL.revokeObjectURL(selectedPreviewUrl);
            selectedPreviewUrl = null;
        }
        previewImage.removeAttribute("src");
        imagePreview.hidden = true;
        uploadArea.hidden = false;
        uploadPredictBtn.disabled = true;
        setUploadAlerts({});
        renderWaitingOrError(
            "upload",
            "waiting",
            "Ready for recognition",
            "Upload an image and click Recognise Image to view detections, confidence scores, and bounding boxes."
        );
    }

    if (uploadArea && imageInput) {
        uploadArea.addEventListener("click", () => imageInput.click());
        uploadArea.addEventListener("keydown", e => {
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                imageInput.click();
            }
        });
        imageInput.addEventListener("change", e => {
            handleUploadSelection(e.target.files[0]);
        });
        uploadArea.addEventListener("dragover", e => {
            e.preventDefault();
            uploadArea.classList.add("drag-over");
        });
        uploadArea.addEventListener("dragleave", () => uploadArea.classList.remove("drag-over"));
        uploadArea.addEventListener("drop", e => {
            e.preventDefault();
            uploadArea.classList.remove("drag-over");
            handleUploadSelection(e.dataTransfer.files[0]);
        });
    }

    changeImageBtn?.addEventListener("click", () => imageInput.click());
    removeImageBtn?.addEventListener("click", clearUploadSelection);

    window.addEventListener("resize", () => {
        if (!imagePreview.hidden && previewImage.naturalWidth) {
            drawDetectionBoxes(previewOverlay, previewImage.naturalWidth, previewImage.naturalHeight, lastUploadDetections);
        }
    });

    async function submitPrediction(file, sourceType) {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("source_type", sourceType);
        return fetchJson("/api/predict", {
            method: "POST",
            body: formData,
            timeoutMs: 95000,
        });
    }

    uploadPredictBtn?.addEventListener("click", async () => {
        if (!selectedUploadFile) {
            setUploadAlerts({ error: "Please select an image before starting recognition." });
            return;
        }
        setUploadAlerts({});
        uploadPredictBtn.disabled = true;
        uploadSpinner.hidden = false;
        uploadPredictLabel.textContent = "Analysing Image...";
        renderWaitingOrError("upload", "loading", "Running AI Recognition", "Sending image to the deployed YOLO model...");

        try {
            const result = await submitPrediction(selectedUploadFile, "upload");
            lastUploadDetections = result.detections || [];
            if (previewImage.naturalWidth) {
                drawDetectionBoxes(previewOverlay, previewImage.naturalWidth, previewImage.naturalHeight, lastUploadDetections);
            }
            renderPredictionResult(result, "upload");
            showToast(result.message || "Recognition completed.", "success");
        } catch (err) {
            setUploadAlerts({ error: err.message });
            renderWaitingOrError("upload", "error", "Recognition Failed", err.message);
            showToast(err.message, "error");
        } finally {
            uploadPredictBtn.disabled = !selectedUploadFile;
            uploadSpinner.hidden = true;
            uploadPredictLabel.textContent = "Recognise Image";
        }
    });

    // =========================================
    // 2B. PREDICT — WEBCAM / CAMERA
    // =========================================
    const video = document.getElementById("webcam-video");
    const webcamOverlay = document.getElementById("webcam-overlay");
    const webcamCanvas = document.getElementById("webcam-canvas");
    const cameraPlaceholder = document.getElementById("camera-placeholder");
    const cameraFacingSelect = document.getElementById("camera-facing");
    const webcamErrorBanner = document.getElementById("webcam-error-banner");

    const startCameraBtn = document.getElementById("start-camera");
    const captureBtn = document.getElementById("capture-button");
    const continuousBtn = document.getElementById("continuous-button");
    const stopCameraBtn = document.getElementById("stop-camera");

    const capturedPreviewBox = document.getElementById("captured-preview-box");
    const capturedPreviewImg = document.getElementById("captured-preview-image");
    const capturedPreviewOverlay = document.getElementById("captured-preview-overlay");
    const discardCaptureBtn = document.getElementById("discard-capture");
    const submitCaptureBtn = document.getElementById("submit-capture-button");
    const captureSpinner = document.getElementById("capture-spinner");
    const submitCaptureLabel = document.getElementById("submit-capture-label");

    let cameraStream = null;
    let continuousTimer = null;
    let webcamBusy = false;
    let capturedBlobFile = null;
    let capturedPreviewUrl = null;

    function setWebcamError(msg = "") {
        webcamErrorBanner.hidden = !msg;
        webcamErrorBanner.textContent = msg;
    }

    function clearCapturedStill() {
        capturedBlobFile = null;
        if (capturedPreviewUrl) {
            URL.revokeObjectURL(capturedPreviewUrl);
            capturedPreviewUrl = null;
        }
        capturedPreviewImg.removeAttribute("src");
        capturedPreviewBox.hidden = true;
    }

    async function startCamera() {
        setWebcamError("");
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            const msg = "Camera access is not supported in this browser or context. Please use HTTPS or localhost.";
            setWebcamError(msg);
            showToast(msg, "error");
            return;
        }

        stopCamera();
        const facingMode = cameraFacingSelect ? cameraFacingSelect.value : "user";

        try {
            cameraStream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
                audio: false,
            });
            video.srcObject = cameraStream;

            await new Promise((resolve, reject) => {
                if (video.readyState >= 2 && video.videoWidth > 0) return resolve();
                const timeout = setTimeout(() => reject(new Error("Camera timed out while starting.")), 10000);
                video.addEventListener("loadeddata", () => {
                    clearTimeout(timeout);
                    resolve();
                }, { once: true });
                video.play().catch(err => {
                    clearTimeout(timeout);
                    reject(err);
                });
            });

            await video.play();
            cameraPlaceholder.hidden = true;
            startCameraBtn.disabled = true;
            captureBtn.disabled = false;
            continuousBtn.disabled = false;
            stopCameraBtn.disabled = false;
            renderWaitingOrError("webcam", "waiting", "Camera Active", "Capture a still image to preview & recognise, or start continuous recognition.");
        } catch (err) {
            stopCamera();
            let message = "Unable to access the camera. Please verify your device camera is connected and permission is granted.";
            if (err && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError")) {
                message = "Camera permission was denied. Please allow camera access in your browser settings and try again.";
            } else if (err && (err.name === "NotFoundError" || err.name === "DevicesNotFoundError")) {
                message = "No camera device was detected on this device.";
            }
            setWebcamError(message);
            showToast(message, "error");
        }
    }

    function stopContinuous() {
        if (continuousTimer) {
            clearInterval(continuousTimer);
            continuousTimer = null;
        }
        continuousBtn.textContent = "Start Continuous Recognition";
        continuousBtn.classList.remove("danger-button");
        continuousBtn.classList.add("secondary-button");
    }

    function stopCamera() {
        stopContinuous();
        if (cameraStream) {
            cameraStream.getTracks().forEach(track => track.stop());
            cameraStream = null;
        }
        if (video) video.srcObject = null;
        if (webcamOverlay) {
            const ctx = webcamOverlay.getContext("2d");
            ctx.clearRect(0, 0, webcamOverlay.width, webcamOverlay.height);
        }
        if (cameraPlaceholder) cameraPlaceholder.hidden = false;
        if (startCameraBtn) startCameraBtn.disabled = false;
        if (captureBtn) captureBtn.disabled = true;
        if (continuousBtn) continuousBtn.disabled = true;
        if (stopCameraBtn) stopCameraBtn.disabled = true;
    }

    async function grabCameraFrameFile() {
        if (!cameraStream || video.readyState < 2 || !video.videoWidth) {
            throw new Error("Camera stream is not ready yet.");
        }
        webcamCanvas.width = video.videoWidth;
        webcamCanvas.height = video.videoHeight;
        webcamCanvas.getContext("2d").drawImage(video, 0, 0, webcamCanvas.width, webcamCanvas.height);

        const blob = await new Promise(res => webcamCanvas.toBlob(res, "image/jpeg", 0.88));
        if (!blob) throw new Error("Failed to capture image from camera.");
        return new File([blob], `webcam-${Date.now()}.jpg`, { type: "image/jpeg" });
    }

    startCameraBtn?.addEventListener("click", startCamera);
    stopCameraBtn?.addEventListener("click", () => {
        stopCamera();
        renderWaitingOrError("webcam", "waiting", "Waiting for camera", "Start your camera to capture a still photo or run continuous recognition.");
    });

    cameraFacingSelect?.addEventListener("change", () => {
        if (cameraStream) startCamera();
    });

    // Capture still image -> show preview before submitting
    captureBtn?.addEventListener("click", async () => {
        setWebcamError("");
        try {
            const file = await grabCameraFrameFile();
            capturedBlobFile = file;
            if (capturedPreviewUrl) URL.revokeObjectURL(capturedPreviewUrl);
            capturedPreviewUrl = URL.createObjectURL(file);

            capturedPreviewImg.src = capturedPreviewUrl;
            capturedPreviewImg.onload = () => {
                drawDetectionBoxes(capturedPreviewOverlay, capturedPreviewImg.naturalWidth, capturedPreviewImg.naturalHeight, []);
            };
            capturedPreviewBox.hidden = false;
            submitCaptureBtn.disabled = false;
            renderWaitingOrError("webcam", "waiting", "Snapshot Captured", "Preview your captured photo and click Recognise Captured Image.");
        } catch (err) {
            setWebcamError(err.message);
        }
    });

    discardCaptureBtn?.addEventListener("click", clearCapturedStill);

    submitCaptureBtn?.addEventListener("click", async () => {
        if (!capturedBlobFile) return;
        setWebcamError("");
        submitCaptureBtn.disabled = true;
        captureSpinner.hidden = false;
        submitCaptureLabel.textContent = "Analysing Capture...";
        renderWaitingOrError("webcam", "loading", "Running AI Recognition", "Analysing captured image with YOLO...");

        try {
            const result = await submitPrediction(capturedBlobFile, "webcam");
            if (capturedPreviewImg.naturalWidth) {
                drawDetectionBoxes(capturedPreviewOverlay, capturedPreviewImg.naturalWidth, capturedPreviewImg.naturalHeight, result.detections || []);
            }
            renderPredictionResult(result, "webcam");
            showToast(result.message || "Capture recognition completed.", "success");
        } catch (err) {
            setWebcamError(err.message);
            renderWaitingOrError("webcam", "error", "Recognition Failed", err.message);
            showToast(err.message, "error");
        } finally {
            submitCaptureBtn.disabled = false;
            captureSpinner.hidden = true;
            submitCaptureLabel.textContent = "Recognise Captured Image";
        }
    });

    async function runContinuousFrame() {
        if (!cameraStream || webcamBusy) return;
        webcamBusy = true;
        try {
            const frameFile = await grabCameraFrameFile();
            const result = await submitPrediction(frameFile, "webcam");
            if (cameraStream) {
                drawDetectionBoxes(webcamOverlay, video.videoWidth, video.videoHeight, result.detections || []);
                renderPredictionResult(result, "webcam");
            }
        } catch (err) {
            if (continuousTimer) {
                setWebcamError(`Continuous recognition paused: ${err.message}`);
                stopContinuous();
            }
        } finally {
            webcamBusy = false;
        }
    }

    continuousBtn?.addEventListener("click", () => {
        if (continuousTimer) {
            stopContinuous();
        } else {
            setWebcamError("");
            continuousBtn.textContent = "Stop Continuous Recognition";
            continuousBtn.classList.remove("secondary-button");
            continuousBtn.classList.add("danger-button");
            runContinuousFrame();
            continuousTimer = setInterval(runContinuousFrame, 2800);
        }
    });

    document.addEventListener("visibilitychange", () => {
        if (document.hidden && cameraStream) stopCamera();
    });
    window.addEventListener("beforeunload", stopCamera);

    // =========================================
    // 3. HISTORY PAGE
    // =========================================
    const historyBody = document.getElementById("history-table-body");
    const historySearch = document.getElementById("history-search");
    const historyResultFilter = document.getElementById("history-result-filter");
    const historySourceFilter = document.getElementById("history-source-filter");
    const historyDateFrom = document.getElementById("history-date-from");
    const historyDateTo = document.getElementById("history-date-to");
    const historyPagination = document.getElementById("history-pagination");
    const historyPageInfo = document.getElementById("history-page-info");
    const historyPageButtons = document.getElementById("history-page-buttons");

    let historyPage = 1;
    let searchDebounce = null;

    async function loadHistory(page = historyPage) {
        historyPage = page;
        const params = new URLSearchParams({
            search: historySearch.value.trim(),
            result: historyResultFilter.value,
            source: historySourceFilter.value,
            date_from: historyDateFrom.value,
            date_to: historyDateTo.value,
            page: String(historyPage),
            page_size: "10",
        });

        try {
            const data = await fetchJson(`/api/history?${params.toString()}`);
            const summary = data.summary || {};
            document.getElementById("history-total").textContent = summary.total_all ?? 0;
            document.getElementById("history-matches").textContent = summary.detected_count ?? 0;
            document.getElementById("history-misses").textContent = summary.not_detected_count ?? 0;

            const records = data.records || [];
            if (!records.length) {
                historyBody.innerHTML = `<tr><td colspan="9" class="empty-table">No recognition records match the current filters.</td></tr>`;
                historyPagination.hidden = true;
                return;
            }

            historyBody.innerHTML = records.map(r => {
                const detected = Boolean(r.detected);
                const classes = r.detected_classes && r.detected_classes.length
                    ? r.detected_classes.join(", ")
                    : "None";
                return `
                    <tr>
                        <td><strong>#${r.id}</strong></td>
                        <td>
                            <img class="thumb-img" src="${escapeHTML(apiUrl(r.image_url || ""))}" alt="${escapeHTML(r.filename)}" loading="lazy">
                        </td>
                        <td>${escapeHTML(r.filename)}</td>
                        <td>
                            <span class="table-result ${detected ? "detected" : "not-detected"}">
                                ${detected ? "Object detected" : "Object not detected"}
                            </span>
                        </td>
                        <td>${escapeHTML(classes)}</td>
                        <td>${escapeHTML(formatConfidence(r.confidence))}</td>
                        <td>${escapeHTML(r.created_at)}</td>
                        <td><span class="source-tag">${escapeHTML(r.source)}</span></td>
                        <td>
                            <div class="table-actions">
                                <button class="icon-btn" type="button" data-view-record="${r.id}">View</button>
                                <button class="icon-btn delete" type="button" data-delete-record="${r.id}">Delete</button>
                            </div>
                        </td>
                    </tr>
                `;
            }).join("");

            const pag = data.pagination || { page: 1, total_pages: 1, total: records.length, page_size: 10 };
            const start = (pag.page - 1) * pag.page_size + 1;
            const end = Math.min(pag.total, pag.page * pag.page_size);
            historyPageInfo.textContent = `Showing ${start}–${end} of ${pag.total} records (Page ${pag.page} of ${pag.total_pages})`;

            let btnsHtml = `<button class="page-btn" type="button" ${pag.page <= 1 ? "disabled" : ""} data-page-num="${pag.page - 1}">Prev</button>`;
            for (let p = 1; p <= pag.total_pages; p++) {
                if (pag.total_pages <= 7 || p === 1 || p === pag.total_pages || Math.abs(p - pag.page) <= 1) {
                    btnsHtml += `<button class="page-btn ${p === pag.page ? "active" : ""}" type="button" data-page-num="${p}">${p}</button>`;
                }
            }
            btnsHtml += `<button class="page-btn" type="button" ${pag.page >= pag.total_pages ? "disabled" : ""} data-page-num="${pag.page + 1}">Next</button>`;
            historyPageButtons.innerHTML = btnsHtml;
            historyPagination.hidden = false;
        } catch (err) {
            historyBody.innerHTML = `<tr><td colspan="9" class="empty-table">${escapeHTML(err.message)}</td></tr>`;
        }
    }

    async function openHistoryDetail(recordId) {
        try {
            const data = await fetchJson(`/api/history/${recordId}`);
            const r = data.record;
            const detections = r.detections || [];
            modalEyebrow.textContent = `HISTORY RECORD #${r.id}`;
            modalTitle.textContent = r.filename;
            modalBody.innerHTML = `
                <div class="preview-stage" style="margin-bottom:16px;">
                    <img id="modal-detail-img" src="${escapeHTML(apiUrl(r.image_url || ""))}" alt="${escapeHTML(r.filename)}">
                    <canvas id="modal-detail-canvas" aria-hidden="true"></canvas>
                </div>
                <div class="result-meta-grid">
                    <div class="result-meta-item"><span>Status</span><strong>${r.detected ? "Object detected" : "Object not detected"}</strong></div>
                    <div class="result-meta-item"><span>Confidence</span><strong>${escapeHTML(formatConfidence(r.confidence))}</strong></div>
                    <div class="result-meta-item"><span>Source</span><strong style="text-transform:capitalize;">${escapeHTML(r.source)}</strong></div>
                    <div class="result-meta-item"><span>Timestamp (UTC)</span><strong>${escapeHTML(r.created_at)}</strong></div>
                </div>
                ${detections.length ? `
                    <div class="detection-list">
                        <div class="detection-list-title">Model Detections</div>
                        ${detections.map(d => `
                            <div class="detection-row">
                                <span><strong>${escapeHTML(d.name)}</strong></span>
                                <span>${escapeHTML(formatConfidence(d.confidence))}</span>
                            </div>
                        `).join("")}
                    </div>
                ` : ""}
            `;
            detailModal.hidden = false;
            const img = document.getElementById("modal-detail-img");
            const canvas = document.getElementById("modal-detail-canvas");
            img.onload = () => drawDetectionBoxes(canvas, img.naturalWidth, img.naturalHeight, detections);
            if (img.complete && img.naturalWidth) {
                drawDetectionBoxes(canvas, img.naturalWidth, img.naturalHeight, detections);
            }
        } catch (err) {
            showToast(err.message, "error");
        }
    }

    historySearch?.addEventListener("input", () => {
        clearTimeout(searchDebounce);
        searchDebounce = setTimeout(() => loadHistory(1), 260);
    });
    [historyResultFilter, historySourceFilter, historyDateFrom, historyDateTo].forEach(el => {
        el?.addEventListener("change", () => loadHistory(1));
    });
    document.getElementById("history-reset-filters")?.addEventListener("click", () => {
        historySearch.value = "";
        historyResultFilter.value = "all";
        historySourceFilter.value = "all";
        historyDateFrom.value = "";
        historyDateTo.value = "";
        loadHistory(1);
    });
    document.getElementById("refresh-history")?.addEventListener("click", () => loadHistory(historyPage));

    historyPageButtons?.addEventListener("click", e => {
        const btn = e.target.closest("[data-page-num]");
        if (btn && !btn.disabled) loadHistory(Number(btn.dataset.pageNum));
    });

    historyBody?.addEventListener("click", async e => {
        const viewBtn = e.target.closest("[data-view-record]");
        if (viewBtn) {
            openHistoryDetail(Number(viewBtn.dataset.viewRecord));
            return;
        }
        const delBtn = e.target.closest("[data-delete-record]");
        if (delBtn) {
            const id = Number(delBtn.dataset.deleteRecord);
            const ok = await askConfirm("Delete History Record", `Delete recognition record #${id} and remove its unreferenced image?`, "Delete");
            if (!ok) return;
            try {
                await fetchJson(`/api/history/${id}`, { method: "DELETE" });
                showToast(`Record #${id} deleted.`, "success");
                loadHistory(historyPage);
                loadDashboard();
            } catch (err) {
                showToast(err.message, "error");
            }
        }
    });

    document.getElementById("clear-history-button")?.addEventListener("click", async () => {
        const ok = await askConfirm("Clear All History", "This will permanently delete all prediction history records. Continue?", "Clear All");
        if (!ok) return;
        try {
            const res = await fetchJson("/api/history?confirm=true", { method: "DELETE" });
            showToast(`Cleared ${res.deleted_count} history record(s).`, "success");
            loadHistory(1);
            loadDashboard();
        } catch (err) {
            showToast(err.message, "error");
        }
    });

    // =========================================
    // 4. GALLERY PAGE
    // =========================================
    const galleryGrid = document.getElementById("gallery-page-grid");
    const galleryUploadInput = document.getElementById("gallery-upload-input");
    const gallerySearch = document.getElementById("gallery-search");
    const galleryResultFilter = document.getElementById("gallery-result-filter");
    const gallerySourceFilter = document.getElementById("gallery-source-filter");
    let galleryDebounce = null;
    let galleryItemsCache = [];

    async function loadGallery() {
        if (!galleryGrid) return;
        const params = new URLSearchParams({
            search: gallerySearch.value.trim(),
            result: galleryResultFilter.value,
            source: gallerySourceFilter.value,
        });

        try {
            const data = await fetchJson(`/api/gallery?${params.toString()}`);
            galleryItemsCache = data.images || [];
            if (!galleryItemsCache.length) {
                galleryGrid.innerHTML = `<div class="empty-state"><p>No images in the gallery yet. Run a prediction or click <strong>+ Upload Image</strong> above.</p></div>`;
                return;
            }

            galleryGrid.innerHTML = galleryItemsCache.map(item => {
                const resClass = item.prediction_result === "detected"
                    ? "detected"
                    : item.prediction_result === "not_detected"
                        ? "not-detected"
                        : "unanalysed";
                const resLabel = item.prediction_result === "detected"
                    ? "Detected"
                    : item.prediction_result === "not_detected"
                        ? "Not Detected"
                        : "Unanalysed";

                return `
                    <article class="gallery-item-card">
                        <div class="gallery-thumb-wrap" data-gallery-view="${item.id}">
                            <img src="${escapeHTML(apiUrl(item.image_url))}" alt="${escapeHTML(item.filename)}" loading="lazy">
                        </div>
                        <div class="gallery-card-body">
                            <div class="gallery-card-title" title="${escapeHTML(item.filename)}">${escapeHTML(item.filename)}</div>
                            <div class="gallery-card-meta">
                                <span class="table-result ${resClass}">${resLabel}</span>
                                <span>${escapeHTML(item.created_at.slice(0, 10))}</span>
                            </div>
                            <div class="gallery-card-meta">
                                <span>Source: ${escapeHTML(item.source)}</span>
                                <span>${item.confidence !== null && item.confidence !== undefined ? formatConfidence(item.confidence) : ""}</span>
                            </div>
                            <div class="gallery-card-actions">
                                <button class="icon-btn" type="button" data-gallery-view="${item.id}">Details</button>
                                <button class="icon-btn" type="button" data-gallery-predict="${item.id}">Predict</button>
                                <button class="icon-btn delete" type="button" data-gallery-delete="${item.id}">Delete</button>
                            </div>
                        </div>
                    </article>
                `;
            }).join("");
        } catch (err) {
            galleryGrid.innerHTML = `<div class="empty-state"><p>${escapeHTML(err.message)}</p></div>`;
        }
    }

    galleryUploadInput?.addEventListener("change", async () => {
        const files = Array.from(galleryUploadInput.files || []);
        if (!files.length) return;
        let uploaded = 0;

        for (const rawFile of files) {
            try {
                const { file } = await optimizeImageForUpload(rawFile);
                const form = new FormData();
                form.append("file", file);
                await fetchJson("/api/gallery", { method: "POST", body: form });
                uploaded += 1;
            } catch (err) {
                showToast(`${rawFile.name}: ${err.message}`, "error");
            }
        }
        galleryUploadInput.value = "";
        if (uploaded > 0) {
            showToast(`Added ${uploaded} image(s) to gallery.`, "success");
            loadGallery();
        }
    });

    gallerySearch?.addEventListener("input", () => {
        clearTimeout(galleryDebounce);
        galleryDebounce = setTimeout(loadGallery, 260);
    });
    [galleryResultFilter, gallerySourceFilter].forEach(el => el?.addEventListener("change", loadGallery));
    document.getElementById("gallery-reset-filters")?.addEventListener("click", () => {
        gallerySearch.value = "";
        galleryResultFilter.value = "all";
        gallerySourceFilter.value = "all";
        loadGallery();
    });
    document.getElementById("refresh-gallery")?.addEventListener("click", loadGallery);

    async function loadGalleryItemIntoPredict(item) {
        try {
            const resp = await fetch(apiUrl(item.image_url));
            const blob = await resp.blob();
            const file = new File([blob], item.filename || "gallery-image.jpg", { type: blob.type || "image/jpeg" });
            showPage("predict", { mode: "upload" });
            await handleUploadSelection(file);
        } catch {
            showToast("Unable to load gallery image into Predict.", "error");
        }
    }

    galleryGrid?.addEventListener("click", async e => {
        const viewEl = e.target.closest("[data-gallery-view]");
        if (viewEl) {
            const item = galleryItemsCache.find(i => i.id === Number(viewEl.dataset.galleryView));
            if (!item) return;
            modalEyebrow.textContent = `GALLERY IMAGE #${item.id}`;
            modalTitle.textContent = item.filename;
            const detections = item.detections || [];
            modalBody.innerHTML = `
                <div class="preview-stage" style="margin-bottom:16px;">
                    <img id="modal-gal-img" src="${escapeHTML(apiUrl(item.image_url))}" alt="${escapeHTML(item.filename)}">
                    <canvas id="modal-gal-canvas" aria-hidden="true"></canvas>
                </div>
                <div class="result-meta-grid">
                    <div class="result-meta-item"><span>Recognition Result</span><strong style="text-transform:capitalize;">${escapeHTML(item.prediction_result.replace("_", " "))}</strong></div>
                    <div class="result-meta-item"><span>Confidence</span><strong>${escapeHTML(formatConfidence(item.confidence))}</strong></div>
                    <div class="result-meta-item"><span>Source</span><strong style="text-transform:capitalize;">${escapeHTML(item.source)}</strong></div>
                    <div class="result-meta-item"><span>Uploaded (UTC)</span><strong>${escapeHTML(item.created_at)}</strong></div>
                </div>
                <div style="margin-top:16px;display:flex;justify-content:flex-end;gap:10px;">
                    <button class="primary-button" type="button" id="modal-send-predict">Recognise in Predict →</button>
                </div>
            `;
            detailModal.hidden = false;
            const img = document.getElementById("modal-gal-img");
            const canvas = document.getElementById("modal-gal-canvas");
            img.onload = () => drawDetectionBoxes(canvas, img.naturalWidth, img.naturalHeight, detections);
            if (img.complete && img.naturalWidth) {
                drawDetectionBoxes(canvas, img.naturalWidth, img.naturalHeight, detections);
            }
            document.getElementById("modal-send-predict")?.addEventListener("click", () => {
                closeDetailModal();
                loadGalleryItemIntoPredict(item);
            });
            return;
        }

        const predBtn = e.target.closest("[data-gallery-predict]");
        if (predBtn) {
            const item = galleryItemsCache.find(i => i.id === Number(predBtn.dataset.galleryPredict));
            if (item) loadGalleryItemIntoPredict(item);
            return;
        }

        const delBtn = e.target.closest("[data-gallery-delete]");
        if (delBtn) {
            const id = Number(delBtn.dataset.galleryDelete);
            const ok = await askConfirm("Delete Gallery Image", "Are you sure you want to permanently remove this image from the gallery?", "Delete");
            if (!ok) return;
            try {
                await fetchJson(`/api/gallery/${id}`, { method: "DELETE" });
                showToast("Gallery image deleted.", "success");
                loadGallery();
            } catch (err) {
                showToast(err.message, "error");
            }
        }
    });

    // =========================================
    // 5. ANALYTICS PAGE
    // =========================================
    let currentPeriod = "daily";
    let resultsChart = null;
    let sourcesChart = null;
    let timelineChart = null;
    let classesChart = null;

    function destroyChart(chart) {
        if (chart) chart.destroy();
    }

    async function loadAnalytics(period = currentPeriod) {
        currentPeriod = period;
        document.querySelectorAll(".period-button").forEach(btn => {
            btn.classList.toggle("active", btn.dataset.period === period);
        });

        const titleMap = {
            daily: ["Daily Recognition Activity", "Prediction volume and detection outcomes by day."],
            weekly: ["Weekly Recognition Activity", "Prediction volume and detection outcomes grouped by ISO week."],
            monthly: ["Monthly Recognition Activity", "Prediction volume and detection outcomes grouped by month."],
        };
        document.getElementById("timeline-chart-title").textContent = titleMap[period][0];
        document.getElementById("timeline-chart-subtitle").textContent = titleMap[period][1];

        try {
            const data = await fetchJson(`/api/analytics?period=${encodeURIComponent(period)}`);
            const s = data.summary || {};
            const timeline = data.timeline || [];
            const topClasses = data.top_classes || [];

            document.getElementById("analytics-total").textContent = s.total ?? 0;
            document.getElementById("analytics-matches").textContent = s.detected ?? 0;
            document.getElementById("analytics-misses").textContent = s.not_detected ?? 0;
            document.getElementById("analytics-rate").textContent = `${((Number(s.detection_rate || 0)) * 100).toFixed(1)}% detection rate`;
            document.getElementById("analytics-confidence").textContent =
                s.average_confidence !== null && s.average_confidence !== undefined
                    ? `${(Number(s.average_confidence) * 100).toFixed(1)}%`
                    : "N/A";

            if (typeof Chart === "undefined") {
                showToast("Chart.js failed to load. Check internet connection.", "error");
                return;
            }

            destroyChart(resultsChart);
            resultsChart = new Chart(document.getElementById("results-chart"), {
                type: "doughnut",
                data: {
                    labels: ["Objects Detected", "Objects Not Detected"],
                    datasets: [{
                        data: [s.detected || 0, s.not_detected || 0],
                        backgroundColor: ["#15803d", "#be123c"],
                        borderWidth: 0,
                    }],
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    cutout: "66%",
                    plugins: { legend: { position: "bottom" } },
                },
            });

            destroyChart(sourcesChart);
            sourcesChart = new Chart(document.getElementById("sources-chart"), {
                type: "pie",
                data: {
                    labels: ["Image Uploads", "Webcam Captures"],
                    datasets: [{
                        data: [s.uploads || 0, s.webcam || 0],
                        backgroundColor: ["#2563eb", "#0e7490"],
                        borderWidth: 0,
                    }],
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: { legend: { position: "bottom" } },
                },
            });

            destroyChart(timelineChart);
            timelineChart = new Chart(document.getElementById("daily-chart"), {
                type: "line",
                data: {
                    labels: timeline.length ? timeline.map(t => t.label) : ["No Data"],
                    datasets: [
                        {
                            label: "Detected",
                            data: timeline.length ? timeline.map(t => t.detected) : [0],
                            borderColor: "#15803d",
                            backgroundColor: "rgba(21, 128, 61, 0.12)",
                            fill: true,
                            tension: 0.3,
                        },
                        {
                            label: "Not Detected",
                            data: timeline.length ? timeline.map(t => t.not_detected) : [0],
                            borderColor: "#be123c",
                            backgroundColor: "rgba(190, 18, 60, 0.08)",
                            fill: true,
                            tension: 0.3,
                        },
                    ],
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: { legend: { position: "bottom" } },
                    scales: { y: { beginAtZero: true, ticks: { precision: 0 } } },
                },
            });

            destroyChart(classesChart);
            classesChart = new Chart(document.getElementById("classes-chart"), {
                type: "bar",
                data: {
                    labels: topClasses.length ? topClasses.map(c => c.name) : ["No detected objects yet"],
                    datasets: [{
                        label: "Detection Count",
                        data: topClasses.length ? topClasses.map(c => c.count) : [0],
                        backgroundColor: "#2563eb",
                        borderRadius: 8,
                    }],
                },
                options: {
                    indexAxis: "y",
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: { legend: { display: false } },
                    scales: { x: { beginAtZero: true, ticks: { precision: 0 } } },
                },
            });
        } catch (err) {
            showToast(err.message || "Unable to load analytics.", "error");
        }
    }

    document.querySelectorAll(".period-button").forEach(btn => {
        btn.addEventListener("click", () => loadAnalytics(btn.dataset.period));
    });
    document.getElementById("refresh-analytics")?.addEventListener("click", () => loadAnalytics(currentPeriod));

    // =========================================
    // INITIALISATION
    // =========================================
    checkSystemHealth();
    showPage("dashboard");
});
