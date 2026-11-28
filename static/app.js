
document.addEventListener("DOMContentLoaded", () => {

    // =====================================
    // GENERAL ELEMENTS
    // =====================================

    const pages = document.querySelectorAll(".page");
    const navLinks = document.querySelectorAll(".nav-link");

    const dateElement = document.getElementById("current-date");

    if (dateElement) {
        dateElement.textContent = new Date().toLocaleDateString(
            undefined,
            {
                weekday: "long",
                year: "numeric",
                month: "long",
                day: "numeric"
            }
        );
    }


    // =====================================
    // PAGE NAVIGATION
    // =====================================

    function showPage(pageName) {
        pages.forEach(page => {
            page.classList.toggle("active", page.id === pageName);
        });

        navLinks.forEach(link => {
            link.classList.toggle(
                "active",
                link.dataset.page === pageName
            );
        });

        if (pageName === "history") {
            loadHistory();
        }

        if (pageName === "analytics") {
            loadAnalytics();
        }
    }

    navLinks.forEach(link => {
        link.addEventListener("click", () => {
            showPage(link.dataset.page);
        });
    });

    document.querySelectorAll("[data-go]").forEach(button => {
        button.addEventListener("click", () => {
            showPage(button.dataset.go);
        });
    });


    // Draw model-provided YOLO boxes over the image/camera preview.
    function drawDetectionBoxes(canvas, imageWidth, imageHeight, detections) {
        if (!canvas) return;
        const width = Math.max(1, imageWidth || canvas.clientWidth);
        const height = Math.max(1, imageHeight || canvas.clientHeight);
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.clearRect(0, 0, width, height);
        (detections || []).forEach(item => {
            const b = item.box || item.bbox || item.xyxy;
            if (!Array.isArray(b) || b.length < 4) return;
            let [x1, y1, x2, y2] = b.map(Number);
            if (![x1, y1, x2, y2].every(Number.isFinite)) return;
            // Normalized coordinates (0..1) are converted to pixels.
            if (Math.max(Math.abs(x1), Math.abs(y1), Math.abs(x2), Math.abs(y2)) <= 1.5) {
                x1 *= width; x2 *= width; y1 *= height; y2 *= height;
            }
            const x = Math.max(0, Math.min(width, x1));
            const y = Math.max(0, Math.min(height, y1));
            const w = Math.max(0, Math.min(width - x, x2 - x));
            const h = Math.max(0, Math.min(height - y, y2 - y));
            if (!w || !h) return;
            ctx.lineWidth = Math.max(3, width / 250);
            ctx.strokeStyle = "#00e676";
            ctx.strokeRect(x, y, w, h);
            const label = `${item.name || "Person"} ${(Number(item.confidence || 0) * 100).toFixed(1)}%`;
            ctx.font = `bold ${Math.max(14, width / 35)}px Arial`;
            const labelWidth = ctx.measureText(label).width + 14;
            const labelHeight = Math.max(24, width / 25);
            ctx.fillStyle = "#00a85a";
            ctx.fillRect(x, Math.max(0, y - labelHeight), labelWidth, labelHeight);
            ctx.fillStyle = "#ffffff";
            ctx.fillText(label, x + 7, Math.max(17, y - 7));
        });
    }

    // =====================================
    // PREDICTION RESULT DISPLAY
    // =====================================

    function showResult(data, type = "upload") {
        const isWebcam = type === "webcam";

        const resultContainer = document.getElementById(
            isWebcam ? "webcam-result-content" : "result-content"
        );

        const badge = document.getElementById(
            isWebcam ? "webcam-result-badge" : "result-badge"
        );

        if (!resultContainer || !badge) return;

        const detected = data.detected === true;
        const confidence = Math.max(
            0,
            Math.min(100, Number(data.confidence || 0) * 100)
        );

        badge.textContent = detected ? "PERSON DETECTED" : "NOT DETECTED";
        badge.className = "result-badge " +
            (detected ? "success" : "failure");

        const heading = detected
            ? "Target Person Recognised"
            : "Target Person Not Found";

        const description = detected
            ? "The recognition model identified Daniella Boni in the image."
            : "The recognition model did not identify Daniella Boni in the image.";

        const detections = Array.isArray(data.detections)
            ? data.detections
            : [];
        if (isWebcam) {
            const camera = document.getElementById("webcam-video");
            drawDetectionBoxes(document.getElementById("webcam-overlay"), camera.videoWidth, camera.videoHeight, detections);
        } else if (previewImage && previewImage.complete) {
            drawDetectionBoxes(previewOverlay, previewImage.naturalWidth, previewImage.naturalHeight, detections);
        }

        let detectionHTML = "";

        if (detections.length > 0) {
            detectionHTML = `
                <div class="detection-list">
                    <p><strong>Model detections</strong></p>
                    ${detections.map(item => `
                        <p>${escapeHTML(item.name)}
                        — ${(Number(item.confidence || 0) * 100).toFixed(1)}%</p>
                    `).join("")}
                </div>
            `;
        }

        resultContainer.innerHTML = `
            <div class="empty-result-icon"
                 style="background:${detected ? '#e4f7ef' : '#fff0f1'};
                        color:${detected ? '#15966e' : '#d94b5b'};">
                ${detected ? "✓" : "×"}
            </div>

            <h3>${heading}</h3>
            <p>${description}</p>

            <div class="confidence-label">
                <span>Confidence score</span>
                <strong>${confidence.toFixed(1)}%</strong>
            </div>

            <div class="confidence-track">
                <div class="confidence-fill"
                     style="width:${confidence}%"></div>
            </div>

            ${detectionHTML}

            <p style="margin-top:18px;font-size:10px;">
                ${escapeHTML(data.created_at || "")}
            </p>
        `;
    }


    function showWaitingResult(type = "upload", message = "Your recognition result will appear here after analysis.") {
        const isWebcam = type === "webcam";

        const container = document.getElementById(
            isWebcam ? "webcam-result-content" : "result-content"
        );

        const badge = document.getElementById(
            isWebcam ? "webcam-result-badge" : "result-badge"
        );

        if (container) {
            container.innerHTML = `
                <div class="empty-result-icon">✧</div>
                <h3>Ready for recognition</h3>
                <p>${escapeHTML(message)}</p>
            `;
        }

        if (badge) {
            badge.textContent = "WAITING";
            badge.className = "result-badge";
        }
    }


    function escapeHTML(value) {
        return String(value ?? "").replace(/[&<>"']/g, character => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#039;"
        })[character]);
    }


    // =====================================
    // UPLOAD AND IMAGE PREVIEW
    // =====================================

    const uploadArea = document.getElementById("upload-area");
    const imageInput = document.getElementById("image-input");
    const previewContainer = document.getElementById("image-preview");
    const previewImage = document.getElementById("preview-image");
    const previewOverlay = document.getElementById("preview-overlay");
    const removeImageButton = document.getElementById("remove-image");
    const uploadPredictButton = document.getElementById(
        "upload-predict-button"
    );

    let selectedFile = null;
    let previewURL = null;


    function selectImage(file) {
        if (!file) return;

        const allowedTypes = [
            "image/jpeg",
            "image/png",
            "image/webp"
        ];

        if (!allowedTypes.includes(file.type)) {
            alert("Please select a JPG, JPEG, PNG or WEBP image.");
            return;
        }

        if (file.size > 20 * 1024 * 1024) {
            alert("The image must not exceed 20 MB.");
            return;
        }

        selectedFile = file;

        if (previewURL) {
            URL.revokeObjectURL(previewURL);
        }

        previewURL = URL.createObjectURL(file);

        previewImage.src = previewURL;
        previewImage.onload = () => drawDetectionBoxes(previewOverlay, previewImage.naturalWidth, previewImage.naturalHeight, []);
        previewContainer.hidden = false;
        uploadArea.hidden = true;

        uploadPredictButton.disabled = false;

        showWaitingResult(
            "upload",
            "Your image is ready. Click Run Recognition to analyse it."
        );
    }


    if (uploadArea && imageInput) {
        uploadArea.addEventListener("click", () => {
            imageInput.click();
        });

        imageInput.addEventListener("change", event => {
            selectImage(event.target.files[0]);
        });

        uploadArea.addEventListener("dragover", event => {
            event.preventDefault();
            uploadArea.classList.add("drag-over");
        });

        uploadArea.addEventListener("dragleave", () => {
            uploadArea.classList.remove("drag-over");
        });

        uploadArea.addEventListener("drop", event => {
            event.preventDefault();
            uploadArea.classList.remove("drag-over");

            selectImage(event.dataTransfer.files[0]);
        });
    }


    if (removeImageButton) {
        removeImageButton.addEventListener("click", () => {
            selectedFile = null;
            imageInput.value = "";

            if (previewURL) {
                URL.revokeObjectURL(previewURL);
                previewURL = null;
            }

            previewImage.removeAttribute("src");
            previewContainer.hidden = true;
            uploadArea.hidden = false;

            uploadPredictButton.disabled = true;

            showWaitingResult("upload");
        });
    }


    // =====================================
    // CALL RECOGNITION API
    // =====================================

    async function recogniseImage(file, sourceType) {
        const formData = new FormData();

        formData.append("file", file);
        formData.append("source_type", sourceType);

        const response = await fetch("/api/predict", {
            method: "POST",
            body: formData
        });

        let data;

        try {
            data = await response.json();
        } catch {
            throw new Error("The server returned an invalid response.");
        }

        if (!response.ok) {
            throw new Error(data.detail || "Recognition failed.");
        }

        return data;
    }


    if (uploadPredictButton) {
        uploadPredictButton.addEventListener("click", async () => {
            if (!selectedFile) {
                alert("Please select an image first.");
                return;
            }

            uploadPredictButton.disabled = true;
            uploadPredictButton.textContent = "Analysing image...";

            showWaitingResult("upload", "The AI model is analysing your image. Please wait.");

            try {
                const result = await recogniseImage(selectedFile, "upload");

                showResult(result, "upload");

            } catch (error) {
                showWaitingResult("upload", error.message);
                alert(error.message);

            } finally {
                uploadPredictButton.disabled = false;
                uploadPredictButton.textContent = "Run Recognition →";
            }
        });
    }


    // =====================================
    // PREDICTION MODE SWITCHING
    // =====================================

    const modeButtons = document.querySelectorAll(".mode-button");

    const uploadPanel = document.getElementById("upload-panel");
    const webcamPanel = document.getElementById("webcam-panel");

    modeButtons.forEach(button => {
        button.addEventListener("click", () => {
            modeButtons.forEach(item => item.classList.remove("active"));
            button.classList.add("active");

            const mode = button.dataset.mode;

            uploadPanel.hidden = mode !== "upload";
            webcamPanel.hidden = mode !== "webcam";

            if (mode === "webcam") {
                showPage("predict");
            }
        });
    });


    // =====================================
    // SAVED PHOTO GALLERY
    // =====================================
    const galleryInput = document.getElementById("gallery-input");
    const galleryGrid = document.getElementById("gallery-grid");

    async function loadGallery() {
        if (!galleryGrid) return;
        try {
            const response = await fetch("/api/gallery");
            if (!response.ok) throw new Error("Could not load saved photos.");
            const data = await response.json();
            if (!data.images.length) {
                galleryGrid.innerHTML = '<p class="gallery-empty">No saved photos yet. Select Add Photos to build your gallery.</p>';
                return;
            }
            galleryGrid.innerHTML = data.images.map(image => `
                <div class="gallery-card">
                    <button class="gallery-photo" type="button" data-image-url="${escapeHTML(image.url)}" data-image-name="${escapeHTML(image.name)}" title="Use ${escapeHTML(image.name)}">
                        <img src="${escapeHTML(image.url)}" alt="Saved sample photo"><span>Use this photo</span>
                    </button>
                    <button class="gallery-delete" type="button" data-delete-photo="${escapeHTML(image.name)}" aria-label="Delete saved photo">Delete photo</button>
                </div>`).join("");
        } catch (error) { galleryGrid.innerHTML = `<p class="gallery-empty">${escapeHTML(error.message)}</p>`; }
    }

    if (galleryInput) {
        galleryInput.addEventListener("change", async () => {
            const files = Array.from(galleryInput.files || []);
            for (const file of files) {
                const form = new FormData(); form.append("file", file);
                try {
                    const response = await fetch("/api/gallery", { method: "POST", body: form });
                    const result = await response.json();
                    if (!response.ok) throw new Error(result.detail || "Photo could not be saved.");
                } catch (error) { alert(error.message); }
            }
            galleryInput.value = "";
            loadGallery();
        });
    }

    if (galleryGrid) {
        galleryGrid.addEventListener("click", async event => {
            const deleteButton = event.target.closest("[data-delete-photo]");
            if (deleteButton) {
                const filename = deleteButton.dataset.deletePhoto;
                if (!window.confirm("Delete this saved photo? This cannot be undone.")) return;
                try {
                    const response = await fetch(`/api/gallery/${encodeURIComponent(filename)}`, { method: "DELETE" });
                    const result = await response.json();
                    if (!response.ok) throw new Error(result.detail || "Could not delete photo.");
                    await loadGallery();
                } catch (error) { alert(error.message); }
                return;
            }
            const button = event.target.closest("[data-image-url]");
            if (!button) return;
            try {
                const response = await fetch(button.dataset.imageUrl);
                const blob = await response.blob();
                selectedFile = new File([blob], button.dataset.imageName || "saved-photo.jpg", { type: blob.type || "image/jpeg" });
                previewImage.src = URL.createObjectURL(selectedFile);
                previewContainer.hidden = false; uploadArea.hidden = true; uploadPredictButton.disabled = false;
                previewImage.onload = () => { drawDetectionBoxes(previewOverlay, previewImage.naturalWidth, previewImage.naturalHeight, []); };
                showWaitingResult("upload", "Saved photo selected. Click Run Recognition.");
                window.scrollTo({ top: 0, behavior: "smooth" });
            } catch (error) { alert("Unable to open that saved photo."); }
        });
    }
    loadGallery();


    // =====================================
    // WEBCAM
    // =====================================

    const video = document.getElementById("webcam-video");
    const canvas = document.getElementById("webcam-canvas");
    const cameraPlaceholder = document.getElementById("camera-placeholder");

    const startCameraButton = document.getElementById("start-camera");
    const captureButton = document.getElementById("capture-button");
    const continuousButton = document.getElementById("continuous-button");
    const stopCameraButton = document.getElementById("stop-camera");

    let cameraStream = null;
    let continuousTimer = null;
    let webcamBusy = false;


    async function startCamera() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            alert("Your browser does not support webcam access. Use localhost or HTTPS.");
            return;
        }

        try {
            cameraStream = await navigator.mediaDevices.getUserMedia({
                video: {
                    facingMode: "user"
                },
                audio: false
            });

            video.srcObject = cameraStream;
            await new Promise((resolve, reject) => {
                if (video.readyState >= 2 && video.videoWidth > 0) return resolve();
                const timeout = setTimeout(() => reject(new Error("Camera did not become ready. Please try Start Camera again.")), 10000);
                video.addEventListener("loadeddata", () => { clearTimeout(timeout); resolve(); }, { once: true });
                video.play().catch(error => { clearTimeout(timeout); reject(error); });
            });
            await video.play();
            cameraPlaceholder.hidden = true;
            const overlay = document.getElementById("webcam-overlay");
            if (overlay) overlay.getContext("2d").clearRect(0, 0, overlay.width, overlay.height);

            startCameraButton.disabled = true;
            captureButton.disabled = false;
            continuousButton.disabled = false;
            stopCameraButton.disabled = false;

            showWaitingResult("webcam", "Your camera is ready. Capture an image or start continuous recognition.");

        } catch (error) {
            alert("Unable to access the webcam. Please allow camera permission and try again.");
        }
    }


    function stopCamera() {
        if (continuousTimer) {
            clearInterval(continuousTimer);
            continuousTimer = null;
        }

        if (cameraStream) {
            cameraStream.getTracks().forEach(track => track.stop());
            cameraStream = null;
        }

        video.srcObject = null;
        const overlay = document.getElementById("webcam-overlay");
        if (overlay) overlay.getContext("2d").clearRect(0, 0, overlay.width, overlay.height);

        cameraPlaceholder.hidden = false;

        startCameraButton.disabled = false;
        captureButton.disabled = true;
        continuousButton.disabled = true;
        stopCameraButton.disabled = true;

        continuousButton.textContent = "Start Continuous Recognition";
        continuousButton.classList.remove("danger-button");
    }


    async function captureAndRecognise() {
        if (!cameraStream || webcamBusy) return;

        if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
            showWaitingResult("webcam", "The camera is still starting. Wait a moment and try Capture & Recognise again.");
            return;
        }

        webcamBusy = true;
        const oldCaptureText = captureButton ? captureButton.textContent : "";
        if (captureButton) { captureButton.disabled = true; captureButton.textContent = "Capturing..."; }

        try {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;

            const context = canvas.getContext("2d");

            context.drawImage(
                video,
                0,
                0,
                canvas.width,
                canvas.height
            );

            const blob = await new Promise(resolve => {
                canvas.toBlob(resolve, "image/jpeg", 0.9);
            });

            if (!blob) {
                throw new Error("Unable to capture webcam image.");
            }

            const imageFile = new File(
                [blob],
                "webcam-capture.jpg",
                { type: "image/jpeg" }
            );

            showWaitingResult("webcam", "Photo captured. Sending it to the recognition model...");
            const result = await recogniseImage(imageFile, "webcam");
            showResult(result, "webcam");

        } catch (error) {
            showWaitingResult("webcam", error.message);

            if (!continuousTimer) {
                alert(error.message);
            }

        } finally {
            webcamBusy = false;
            if (captureButton && cameraStream) { captureButton.disabled = false; captureButton.textContent = oldCaptureText || "Capture & Recognise"; }
        }
    }


    if (startCameraButton) {
        startCameraButton.addEventListener("click", startCamera);
    }

    if (captureButton) {
        captureButton.addEventListener("click", captureAndRecognise);
    }

    if (continuousButton) {
        continuousButton.addEventListener("click", () => {
            if (continuousTimer) {
                clearInterval(continuousTimer);
                continuousTimer = null;

                continuousButton.textContent = "Start Continuous Recognition";
                continuousButton.classList.remove("danger-button");

            } else {
                continuousButton.textContent = "Stop Continuous Recognition";
                continuousButton.classList.add("danger-button");

                captureAndRecognise();

                continuousTimer = setInterval(() => {
                    captureAndRecognise();
                }, 2500);
            }
        });
    }

    if (stopCameraButton) {
        stopCameraButton.addEventListener("click", stopCamera);
    }


    // =====================================
    // HISTORY
    // =====================================

    const historyTableBody = document.getElementById(
        "history-table-body"
    );

    const historyTotal = document.getElementById("history-total");
    const historyMatches = document.getElementById("history-matches");
    const historyMisses = document.getElementById("history-misses");


    async function loadHistory() {
        try {
            const response = await fetch("/api/history");

            if (!response.ok) {
                throw new Error("Unable to load recognition history.");
            }

            const data = await response.json();
            const records = data.records || [];

            historyTotal.textContent = records.length;

            historyMatches.textContent = records.filter(
                record => record.detected === 1
            ).length;

            historyMisses.textContent = records.filter(
                record => record.detected === 0
            ).length;

            if (records.length === 0) {
                historyTableBody.innerHTML = `
                    <tr>
                        <td colspan="5" class="empty-table">
                            No recognition records available yet.
                        </td>
                    </tr>
                `;
                return;
            }

            historyTableBody.innerHTML = records.map(record => {
                const detected = Number(record.detected) === 1;

                return `
                    <tr>
                        <td>${escapeHTML(record.created_at)}</td>

                        <td>${escapeHTML(record.filename || "Image")}</td>

                        <td>
                            <span class="source-tag">
                                ${escapeHTML(record.source || "upload")}
                            </span>
                        </td>

                        <td>
                            <span class="table-result ${
                                detected ? "detected" : "not-detected"
                            }">
                                ${detected ? "Detected" : "Not Detected"}
                            </span>
                        </td>

                        <td>
                            ${(Number(record.confidence || 0) * 100).toFixed(1)}%
                        </td>
                    </tr>
                `;
            }).join("");

        } catch (error) {
            historyTableBody.innerHTML = `
                <tr>
                    <td colspan="5" class="empty-table">
                        ${escapeHTML(error.message)}
                    </td>
                </tr>
            `;
        }
    }


    document.getElementById("refresh-history").addEventListener(
        "click",
        loadHistory
    );


    // =====================================
    // ANALYTICS AND CHARTS
    // =====================================

    let resultsChart = null;
    let sourcesChart = null;
    let dailyChart = null;


    function destroyChart(chart) {
        if (chart) chart.destroy();
    }


    async function loadAnalytics() {
        try {
            const response = await fetch("/api/analytics");

            if (!response.ok) {
                throw new Error("Unable to load analytics.");
            }

            const data = await response.json();

            const summary = data.summary || {};
            const daily = data.daily || [];

            document.getElementById("analytics-total").textContent =
                summary.total || 0;

            document.getElementById("analytics-matches").textContent =
                summary.matches || 0;

            document.getElementById("analytics-misses").textContent =
                summary.misses || 0;

            document.getElementById("analytics-confidence").textContent =
                `${(Number(summary.average_confidence || 0) * 100).toFixed(1)}%`;


            if (typeof Chart === "undefined") {
                throw new Error("Chart.js could not load. Check your internet connection.");
            }


            // Recognition results chart

            destroyChart(resultsChart);

            resultsChart = new Chart(
                document.getElementById("results-chart"),
                {
                    type: "doughnut",

                    data: {
                        labels: ["Detected", "Not Detected"],

                        datasets: [{
                            data: [
                                summary.matches || 0,
                                summary.misses || 0
                            ],
                            backgroundColor: ["#15966e", "#d94b5b"],
                            borderWidth: 0,
                            hoverOffset: 7
                        }]
                    },

                    options: {
                        responsive: true,
                        maintainAspectRatio: false,

                        plugins: {
                            legend: {
                                position: "bottom"
                            }
                        },

                        cutout: "68%"
                    }
                }
            );


            // Recognition sources chart

            destroyChart(sourcesChart);

            sourcesChart = new Chart(
                document.getElementById("sources-chart"),
                {
                    type: "pie",

                    data: {
                        labels: ["Image Uploads", "Webcam"],

                        datasets: [{
                            data: [
                                summary.uploads || 0,
                                summary.webcam || 0
                            ],
                            backgroundColor: ["#4169e1", "#7952cc"],
                            borderWidth: 0
                        }]
                    },

                    options: {
                        responsive: true,
                        maintainAspectRatio: false,

                        plugins: {
                            legend: {
                                position: "bottom"
                            }
                        }
                    }
                }
            );


            // Daily activity chart

            destroyChart(dailyChart);

            dailyChart = new Chart(
                document.getElementById("daily-chart"),
                {
                    type: "line",

                    data: {
                        labels: daily.map(item => item.day),

                        datasets: [
                            {
                                label: "Detected",
                                data: daily.map(item => item.matches || 0),
                                borderColor: "#15966e",
                                backgroundColor: "rgba(21,150,110,0.10)",
                                fill: true,
                                tension: 0.35
                            },
                            {
                                label: "Not Detected",
                                data: daily.map(item => item.misses || 0),
                                borderColor: "#d94b5b",
                                backgroundColor: "rgba(217,75,91,0.08)",
                                fill: true,
                                tension: 0.35
                            }
                        ]
                    },

                    options: {
                        responsive: true,
                        maintainAspectRatio: false,

                        plugins: {
                            legend: {
                                position: "bottom"
                            }
                        },

                        scales: {
                            y: {
                                beginAtZero: true,
                                ticks: {
                                    precision: 0
                                }
                            }
                        }
                    }
                }
            );

        } catch (error) {
            console.error("Analytics error:", error);
            alert(error.message);
        }
    }


    document.getElementById("refresh-analytics").addEventListener(
        "click",
        loadAnalytics
    );


    // =====================================
    // INITIAL PAGE
    // =====================================

    showPage("dashboard");

});
