import "./styles.css";
import { containsDevanagari } from "./fonts.js";
import { loadOrientedPhoto } from "./imageLoader.js";
import { OUTPUT_SIZES, checkCanvasSize, getTargetSize, renderPortrait } from "./renderer.js";
import { loadVideoMetadata } from "./videoLoader.js";
import { renderVideoPortrait } from "./videoRenderer.js";
import { analyzePhoto } from "./vision.js";

const PREVIEW_MAX_SIDE = 1400;
const $ = (id) => document.getElementById(id);

const navImageLink = $("nav-image-link");
const navVideoLink = $("nav-video-link");
const startCreatingBtn = $("start-creating-btn");
const startVideoBtn = $("start-video-btn");
const introCardImage = $("intro-card-image");
const introCardVideo = $("intro-card-video");
const studioSection = $("studio");

const tabImage = $("tab-image");
const tabVideo = $("tab-video");
const form = $("controls-form");

const imageUploadSection = $("image-upload-section");
const videoUploadSection = $("video-upload-section");
const imageSizeField = $("image-size-field");
const videoBasicSizeField = $("video-basic-size-field");
const videoBasicDurationField = $("video-basic-duration-field");
const videoAdvancedSection = $("video-advanced-section");
const imageActions = $("image-actions");
const videoActions = $("video-actions");

const dropzone = $("dropzone");
const dropzoneTitle = $("dropzone-title");
const dropzoneMeta = $("dropzone-meta");
const photoInput = $("photo-input");
const photoFileBar = $("photo-file-bar");
const replacePhotoBtn = $("replace-photo-btn");
const removePhotoBtn = $("remove-photo-btn");

const videoDropzone = $("video-dropzone");
const videoDropzoneTitle = $("video-dropzone-title");
const videoDropzoneMeta = $("video-dropzone-meta");
const videoInput = $("video-input");
const sourceVideoWrap = $("source-video-wrap");
const sourceVideoPreview = $("source-video-preview");
const replaceVideoBtn = $("replace-video-btn");
const removeVideoBtn = $("remove-video-btn");

const textInput = $("text-input");
const charCount = $("char-count");
const hindiBadge = $("hindi-badge");
const fontSelect = $("font-select");
const densitySelect = $("density-select");
const detailSelect = $("detail-select");
const sizeSelect = $("size-select");
const outputDims = $("output-dims");
const letterSize = $("letter-size");
const letterSizeValue = $("letter-size-value");
const styleRadios = Array.from(document.querySelectorAll('input[name="style"]'));
const customColorField = $("custom-color-field");
const customColor = $("custom-color");
const customColorHex = $("custom-color-hex");
const bgColor = $("bg-color");
const bgColorHex = $("bg-color-hex");
const swatches = Array.from(document.querySelectorAll(".swatch"));
const removeBg = $("remove-bg");

const videoSizeSelect = $("video-size");
const videoFpsSelect = $("video-fps");
const videoDurationInput = $("video-duration");
const videoFrameEstimate = $("video-frame-estimate");
const keepAudioInput = $("keep-audio");

const renderBtn = $("render-btn");
const downloadBtn = $("download-btn");
const renderVideoBtn = $("render-video-btn");
const cancelVideoBtn = $("cancel-video-btn");
const downloadVideoBtn = $("download-video-btn");

const errorBanner = $("error-banner");
const errorMessage = $("error-message");
const fallbackActions = $("size-fallback-actions");
const errorDetailsWrap = $("error-details-wrap");
const errorDetails = $("error-details");
const infoBanner = $("info-banner");

const spinner = $("spinner");
const statusText = $("status-text");
const progressWrap = $("video-progress-wrap");
const progressBar = $("video-progress");
const progressPct = $("video-progress-pct");
const placeholder = $("empty-placeholder");
const previewCanvas = $("preview-canvas");
const videoOutput = $("video-output");

const exportBar = $("export-bar");
const exportFormat = $("export-format");
const exportResolution = $("export-resolution");
const exportFileSize = $("export-file-size");
const renderAgainBtn = $("render-again-btn");
const exportDownloadBtn = $("export-download-btn");

let mode = "image";
let photo = null;
let analysis = null;
let uploadId = 0;
let previewRunId = 0;
let previewTimer = null;

let videoFile = null;
let videoMeta = null;
let renderedVideo = null;
let videoAbort = null;
let videoRendering = false;

function formatBytes(bytes) {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getText() {
  return textInput.value.replace(/\s+/g, " ").trim().slice(0, 200);
}

function getStyle() {
  const checked = styleRadios.find((r) => r.checked);
  return checked ? checked.value : "photo";
}

function setLoading(busy, message) {
  spinner.classList.toggle("hidden", !busy);
  if (message) statusText.textContent = message;
  renderBtn.disabled = busy;
  downloadBtn.disabled = busy || !photo || !getText();
  renderVideoBtn.disabled = videoRendering || !videoMeta || !getText();
}

function clearError() {
  errorBanner.classList.add("hidden");
  errorMessage.textContent = "";
  fallbackActions.innerHTML = "";
  fallbackActions.classList.add("hidden");
  errorDetailsWrap.classList.add("hidden");
  errorDetails.textContent = "";
}

function showError(msg, smallerSizes = [], technical = "") {
  errorMessage.textContent = msg;
  errorBanner.classList.remove("hidden");
  fallbackActions.innerHTML = "";

  for (const sz of smallerSizes) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-secondary btn-sm";
    btn.textContent = `Use ${sz.label} (${sz.width}×${sz.height})`;
    btn.addEventListener("click", () => {
      sizeSelect.value = sz.key;
      updateSizeLabel();
      clearError();
      downloadImage();
    });
    fallbackActions.appendChild(btn);
  }
  fallbackActions.classList.toggle("hidden", smallerSizes.length === 0);

  if (technical && technical !== msg) {
    errorDetails.textContent = technical;
    errorDetailsWrap.classList.remove("hidden");
  } else {
    errorDetailsWrap.classList.add("hidden");
  }
}

function setInfo(msg) {
  infoBanner.textContent = msg || "";
  infoBanner.classList.toggle("hidden", !msg);
}

function updateExportBar(info) {
  if (!info || !info.format) {
    exportBar.classList.add("hidden");
    return;
  }
  const { format, resolution, sizeText } = info;
  exportFormat.textContent = format;
  exportResolution.textContent = resolution || "";
  exportFileSize.textContent = sizeText || "";
  exportBar.classList.remove("hidden");
}

function setMode(nextMode) {
  if (videoRendering) return;
  mode = nextMode;
  clearError();
  setInfo("");

  const isImg = mode === "image";
  tabImage.classList.toggle("active", isImg);
  tabImage.setAttribute("aria-selected", String(isImg));
  tabVideo.classList.toggle("active", !isImg);
  tabVideo.setAttribute("aria-selected", String(!isImg));

  imageUploadSection.classList.toggle("hidden", !isImg);
  imageSizeField.classList.toggle("hidden", !isImg);
  imageActions.classList.toggle("hidden", !isImg);

  videoUploadSection.classList.toggle("hidden", isImg);
  videoBasicSizeField.classList.toggle("hidden", isImg);
  videoBasicDurationField.classList.toggle("hidden", isImg);
  videoAdvancedSection.classList.toggle("hidden", isImg);
  videoActions.classList.toggle("hidden", isImg);

  if (isImg) {
    videoOutput.classList.add("hidden");
    if (photo && previewCanvas.width > 0) {
      previewCanvas.classList.remove("hidden");
      placeholder.classList.add("hidden");
      const spec = OUTPUT_SIZES[sizeSelect.value] || OUTPUT_SIZES.screen;
      const dims = getTargetSize(photo.width, photo.height, spec.longestSide);
      updateExportBar({ format: "PNG", resolution: `${dims.width} × ${dims.height} px` });
    } else {
      previewCanvas.classList.add("hidden");
      placeholder.classList.remove("hidden");
      updateExportBar(null);
    }
    setLoading(false, photo ? "Image mode ready." : "Upload a JPG or PNG photo and enter your words to begin.");
  } else {
    previewCanvas.classList.add("hidden");
    if (renderedVideo?.url) {
      videoOutput.classList.remove("hidden");
      placeholder.classList.add("hidden");
      updateExportBar({
        format: renderedVideo.ext.toUpperCase(),
        resolution: `${renderedVideo.width} × ${renderedVideo.height} px · ${renderedVideo.fps} fps`,
        sizeText: formatBytes(renderedVideo.blob.size),
      });
    } else {
      videoOutput.classList.add("hidden");
      placeholder.classList.remove("hidden");
      updateExportBar(null);
    }
    setLoading(false, videoMeta ? "Video ready to render." : "Upload an MP4, WebM, or MOV video and enter your words.");
  }
}

function goToStudio(targetMode) {
  setMode(targetMode);
  studioSection.scrollIntoView({ behavior: "smooth", block: "start" });
}

function updateTextStatus() {
  charCount.textContent = `${textInput.value.length} / 200`;
  hindiBadge.classList.toggle("hidden", !containsDevanagari(textInput.value));
  renderVideoBtn.disabled = videoRendering || !videoMeta || !getText();
  downloadBtn.disabled = !photo || !getText();
}

function updateSizeLabel() {
  if (!photo) {
    outputDims.textContent = "";
    return;
  }
  const spec = OUTPUT_SIZES[sizeSelect.value] || OUTPUT_SIZES.screen;
  const { width, height } = getTargetSize(photo.width, photo.height, spec.longestSide);
  outputDims.textContent = `Output: ${width} × ${height} px`;
}

function updateVideoEstimate() {
  if (!videoMeta) {
    videoFrameEstimate.textContent = "";
    return;
  }
  const fps = Number(videoFpsSelect.value) || 15;
  const dur = Math.max(0.5, Math.min(Number(videoDurationInput.value) || 5, videoMeta.duration, 30));
  const frames = Math.max(1, Math.round(dur * fps));
  videoFrameEstimate.textContent = `~${frames} frames`;
}

function getSharedOptions() {
  return {
    text: getText(),
    fontChoice: fontSelect.value,
    letterSize: Number(letterSize.value) || 24,
    density: densitySelect.value,
    style: getStyle(),
    customColor: customColor.value,
    background: bgColor.value,
    removeBg: removeBg.checked,
    detailLevel: detailSelect.value,
  };
}

function clearPhoto() {
  if (photo?.source && typeof photo.source.close === "function") {
    photo.source.close();
  }
  if (analysis?.personMaskCanvas) {
    analysis.personMaskCanvas.width = 0;
    analysis.personMaskCanvas.height = 0;
  }
  photo = null;
  analysis = null;
}

function clearSourcePhoto() {
  photoInput.value = "";
  clearPhoto();
  photoFileBar.classList.add("hidden");
  dropzoneTitle.textContent = "Drop a JPG or PNG photo, or click to browse";
  dropzoneMeta.textContent = "Maximum 10 MB · Sharp front-facing portraits work best";
  outputDims.textContent = "";
  previewCanvas.width = 0;
  previewCanvas.height = 0;
  previewCanvas.classList.add("hidden");
  if (mode === "image") {
    placeholder.classList.remove("hidden");
    updateExportBar(null);
    setLoading(false, "Upload a JPG or PNG photo and enter your words to begin.");
  }
  updateTextStatus();
}

function clearRenderedVideo() {
  if (renderedVideo?.url) URL.revokeObjectURL(renderedVideo.url);
  renderedVideo = null;
  videoOutput.src = "";
  videoOutput.classList.add("hidden");
  downloadVideoBtn.classList.add("hidden");
  if (mode === "video") updateExportBar(null);
}

function clearSourceVideo() {
  videoInput.value = "";
  if (videoMeta?.url) URL.revokeObjectURL(videoMeta.url);
  videoFile = null;
  videoMeta = null;
  sourceVideoPreview.src = "";
  sourceVideoWrap.classList.add("hidden");
  videoDropzoneTitle.textContent = "Drop an MP4, WebM, or MOV video, or click to browse";
  videoDropzoneMeta.textContent = "Maximum 100 MB · Short portrait clips render fastest";
  clearRenderedVideo();
  updateVideoEstimate();
  if (mode === "video") {
    placeholder.classList.remove("hidden");
    setLoading(false, "Upload an MP4, WebM, or MOV video and enter your words.");
  }
  updateTextStatus();
}

async function handleImageUpload(file) {
  if (!file) return;
  clearError();
  setInfo("");
  const myUpload = ++uploadId;
  setLoading(true, "Preparing image...");

  try {
    const loaded = await loadOrientedPhoto(file);
    if (myUpload !== uploadId) {
      if (typeof loaded.source.close === "function") loaded.source.close();
      return;
    }

    clearPhoto();
    photo = { ...loaded, fileName: file.name };
    dropzoneTitle.textContent = file.name;
    dropzoneMeta.textContent = `${loaded.width} × ${loaded.height} px · ${formatBytes(file.size)}`;
    photoFileBar.classList.remove("hidden");
    updateSizeLabel();

    setLoading(true, "Detecting portrait...");
    const result = await analyzePhoto(loaded.source, loaded.width, loaded.height, detailSelect.value);
    if (myUpload !== uploadId) {
      if (result.personMaskCanvas) {
        result.personMaskCanvas.width = 0;
        result.personMaskCanvas.height = 0;
      }
      return;
    }
    analysis = result;

    if (detailSelect.value !== "off" && result.faceCount === 0) {
      setInfo("No face was detected in this image — using uniform letter sizing.");
    }

    if (getText()) {
      await renderPreview();
    } else {
      setLoading(false, "Photo ready. Enter your words to create the portrait.");
    }
  } catch (err) {
    if (myUpload !== uploadId) return;
    showError(err.message || "Could not open that photo. Please upload a valid JPG or PNG file.");
    setLoading(false, "Please upload a valid JPG or PNG photo.");
  }
}

async function handleVideoUpload(file) {
  if (!file) return;
  clearError();
  setInfo("");
  clearRenderedVideo();

  try {
    const meta = await loadVideoMetadata(file);
    if (videoMeta?.url) URL.revokeObjectURL(videoMeta.url);
    videoFile = file;
    videoMeta = meta;

    videoDropzoneTitle.textContent = meta.fileName;
    videoDropzoneMeta.textContent = `${meta.width} × ${meta.height} px · ${meta.duration.toFixed(1)} s · ${formatBytes(meta.fileSize)}`;
    sourceVideoPreview.src = meta.url;
    sourceVideoWrap.classList.remove("hidden");

    const defaultDur = Math.max(1, Math.min(5, Number(meta.duration.toFixed(1))));
    videoDurationInput.max = String(Math.max(1, Math.min(30, Math.ceil(meta.duration))));
    videoDurationInput.value = String(defaultDur);
    updateVideoEstimate();

    setLoading(false, getText() ? "Video ready. Click Render Video to begin." : "Video loaded. Enter your words to begin.");
  } catch (err) {
    showError(err.message || "Could not open that video file.", [], err.message);
    setLoading(false, "Please upload a valid MP4, WebM, or MOV video.");
  }
}

async function renderPreview() {
  if (mode !== "image" || !photo || !analysis) {
    if (mode === "image" && !photo) setLoading(false, "Upload a JPG or PNG photo first.");
    return;
  }
  if (!getText()) {
    setLoading(false, "Enter your words (up to 200 characters) to create the portrait.");
    return;
  }

  const myRun = ++previewRunId;
  clearError();
  setLoading(true, "Creating text pattern...");

  try {
    const opts = getSharedOptions();
    if (opts.detailLevel !== "off" && analysis.faceCount === 0) {
      setInfo("No face was detected in this image — using uniform letter sizing.");
    } else {
      setInfo("");
    }

    const previewLongest = Math.min(
      PREVIEW_MAX_SIDE,
      (OUTPUT_SIZES[sizeSelect.value] || OUTPUT_SIZES.screen).longestSide
    );

    const out = await renderPortrait({
      source: photo.source,
      origWidth: photo.width,
      origHeight: photo.height,
      analysis,
      ...opts,
      sizeKey: sizeSelect.value,
      longestSideOverride: previewLongest,
      asBlob: false,
    });

    if (myRun !== previewRunId) {
      out.canvas.width = 0;
      out.canvas.height = 0;
      return;
    }

    previewCanvas.width = out.width;
    previewCanvas.height = out.height;
    const ctx = previewCanvas.getContext("2d");
    ctx.clearRect(0, 0, out.width, out.height);
    ctx.drawImage(out.canvas, 0, 0);

    out.canvas.width = 0;
    out.canvas.height = 0;

    previewCanvas.classList.remove("hidden");
    placeholder.classList.add("hidden");

    const sizeSpec = OUTPUT_SIZES[sizeSelect.value] || OUTPUT_SIZES.screen;
    const targetDims = getTargetSize(photo.width, photo.height, sizeSpec.longestSide);
    updateExportBar({
      format: "PNG",
      resolution: `${targetDims.width} × ${targetDims.height} px`,
      sizeText: `Font: ${out.font.family}`,
    });
    setLoading(false, `Preview ready (${out.font.family}).`);
  } catch (err) {
    if (myRun !== previewRunId) return;
    showError(err.message || "Could not render the portrait.", err.smallerSizes, err.message);
    setLoading(false, "Unable to render preview.");
  }
}

function queuePreview() {
  updateTextStatus();
  if (mode !== "image" || !photo || !analysis || !getText()) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => renderPreview(), 150);
}

async function downloadImage() {
  if (!photo || !analysis) {
    showError("Please upload a JPG or PNG photo first.");
    return;
  }
  if (!getText()) {
    showError("Please enter your words before downloading.");
    return;
  }

  clearError();
  const opts = getSharedOptions();
  const sizeKey = sizeSelect.value;
  const spec = OUTPUT_SIZES[sizeKey] || OUTPUT_SIZES.screen;
  const myRun = ++previewRunId;
  setLoading(true, `Preparing ${spec.label} PNG...`);

  try {
    const out = await renderPortrait({
      source: photo.source,
      origWidth: photo.width,
      origHeight: photo.height,
      analysis,
      ...opts,
      sizeKey,
      asBlob: true,
    });

    if (myRun !== previewRunId) return;

    const url = URL.createObjectURL(out.blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `text-portrait-${sizeKey}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);

    updateExportBar({
      format: "PNG",
      resolution: `${out.width} × ${out.height} px`,
      sizeText: formatBytes(out.blob.size),
    });
    setLoading(false, `Downloaded ${out.width} × ${out.height} px PNG.`);
  } catch (err) {
    if (myRun !== previewRunId) return;
    showError(err.message || "Could not export PNG.", err.smallerSizes, err.message);
    setLoading(
      false,
      err.smallerSizes ? "Device canvas limit reached for this print size." : "Export failed."
    );
  }
}

async function startVideoRender() {
  if (!videoMeta || !videoFile) {
    showError("Please upload an MP4, WebM, or MOV video first.");
    return;
  }
  if (!getText()) {
    showError("Please enter your words before rendering the video.");
    textInput.focus();
    return;
  }

  clearError();
  setInfo("");
  clearRenderedVideo();

  videoAbort = new AbortController();
  videoRendering = true;
  renderVideoBtn.disabled = true;
  cancelVideoBtn.classList.remove("hidden");
  progressWrap.classList.remove("hidden");
  progressBar.value = 0;
  progressPct.textContent = "0%";
  tabImage.disabled = true;
  setLoading(true, "Preparing video...");

  const opts = getSharedOptions();

  try {
    const result = await renderVideoPortrait({
      file: videoFile,
      videoMeta,
      ...opts,
      videoSize: videoSizeSelect.value,
      fps: Number(videoFpsSelect.value) || 15,
      duration: Number(videoDurationInput.value) || 5,
      keepAudio: keepAudioInput.checked,
      abortSignal: videoAbort.signal,
      onProgress: ({ frame, totalFrames, phase }) => {
        const pct = Math.round((frame / totalFrames) * 100);
        progressBar.value = pct;
        progressPct.textContent = `${pct}%`;
        if (phase === "audio") {
          statusText.textContent = "Almost done — encoding audio...";
        } else if (phase === "encoding") {
          statusText.textContent = `Encoding video (${frame} / ${totalFrames})...`;
        } else {
          statusText.textContent = `Rendering frame ${frame} of ${totalFrames}...`;
        }
      },
      onFramePreview: (canvas) => {
        previewCanvas.width = canvas.width;
        previewCanvas.height = canvas.height;
        previewCanvas.getContext("2d").drawImage(canvas, 0, 0);
        previewCanvas.classList.remove("hidden");
        placeholder.classList.add("hidden");
      },
    });

    const outUrl = URL.createObjectURL(result.blob);
    renderedVideo = { ...result, url: outUrl };

    previewCanvas.classList.add("hidden");
    videoOutput.src = outUrl;
    videoOutput.classList.remove("hidden");
    downloadVideoBtn.classList.remove("hidden");

    updateExportBar({
      format: result.ext.toUpperCase(),
      resolution: `${result.width} × ${result.height} px · ${result.fps} fps`,
      sizeText: formatBytes(result.blob.size),
    });

    if (result.audioSkipped) {
      setInfo("Original audio was skipped (silent clip or audio encoding unavailable in this browser).");
    }
    setLoading(false, `Video ready (${result.width} × ${result.height} px, ${result.fps} fps).`);
  } catch (err) {
    if (err.name === "AbortError") {
      setInfo("Video rendering was cancelled.");
      setLoading(false, "Video rendering cancelled.");
    } else {
      showError("Could not render this video. Try 480p or a shorter clip.", [], err.message);
      setLoading(false, "Video rendering failed.");
    }
  } finally {
    videoRendering = false;
    videoAbort = null;
    tabImage.disabled = false;
    cancelVideoBtn.classList.add("hidden");
    progressWrap.classList.add("hidden");
    renderVideoBtn.disabled = !videoMeta || !getText();
  }
}

function downloadVideo() {
  if (!renderedVideo?.url) return;
  const link = document.createElement("a");
  link.href = renderedVideo.url;
  link.download = `text-portrait.${renderedVideo.ext}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  statusText.textContent = `Downloaded ${renderedVideo.width} × ${renderedVideo.height} px ${renderedVideo.ext.toUpperCase()}.`;
}

// draw clean typographic portrait specimens for the compact overview gallery
function drawExampleGallery() {
  const specimens = document.querySelectorAll(".specimen-canvas");
  const styles = {
    photo: { bg: "#18181b", colors: ["#f5e6d3", "#e2b99b", "#3b82f6", "#d4a373"], font: "600 11px system-ui, sans-serif", word: "PORTRAIT " },
    bw: { bg: "#f8f7f3", colors: ["#1a1a19", "#40403d", "#73726c"], font: "700 11px Georgia, serif", word: "STORIES " },
    custom: { bg: "#f5f0e6", colors: ["#2b4c7e", "#3d6299", "#1f3b66"], font: "700 11px system-ui, sans-serif", word: "CREATE " },
  };

  for (const canvas of specimens) {
    const cfg = styles[canvas.dataset.specimen];
    if (!cfg) continue;
    const w = canvas.width;
    const h = canvas.height;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = cfg.bg;
    ctx.fillRect(0, 0, w, h);

    // build portrait silhouette mask
    const mask = document.createElement("canvas");
    mask.width = w;
    mask.height = h;
    const mCtx = mask.getContext("2d");
    mCtx.fillStyle = "#ffffff";
    mCtx.beginPath();
    mCtx.ellipse(w * 0.5, h * 0.36, w * 0.22, h * 0.22, 0, 0, Math.PI * 2);
    mCtx.fill();
    mCtx.beginPath();
    mCtx.ellipse(w * 0.5, h * 0.96, w * 0.42, h * 0.40, 0, Math.PI, Math.PI * 2);
    mCtx.fill();

    // draw repeated text clipped to silhouette
    const textLayer = document.createElement("canvas");
    textLayer.width = w;
    textLayer.height = h;
    const tCtx = textLayer.getContext("2d");
    tCtx.font = cfg.font;
    tCtx.textBaseline = "top";

    const line = cfg.word.repeat(10);
    for (let y = 0, row = 0; y < h; y += 12, row++) {
      const grad = tCtx.createLinearGradient(0, y, w, y + 12);
      cfg.colors.forEach((col, i) => grad.addColorStop(i / Math.max(1, cfg.colors.length - 1), col));
      tCtx.fillStyle = grad;
      tCtx.fillText(line, -((row * 19) % 52), y);
    }

    tCtx.globalCompositeOperation = "destination-in";
    tCtx.drawImage(mask, 0, 0);
    ctx.drawImage(textLayer, 0, 0);
  }
}

function bindDropzone(zone, input, onFile) {
  zone.addEventListener("click", () => input.click());
  zone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      input.click();
    }
  });
  zone.addEventListener("dragover", (e) => {
    e.preventDefault();
    zone.classList.add("drag-over");
  });
  zone.addEventListener("dragleave", () => zone.classList.remove("drag-over"));
  zone.addEventListener("drop", (e) => {
    e.preventDefault();
    zone.classList.remove("drag-over");
    const file = e.dataTransfer?.files?.[0];
    if (file) onFile(file);
  });
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) onFile(file);
  });
}

navImageLink.addEventListener("click", () => setMode("image"));
navVideoLink.addEventListener("click", () => setMode("video"));
startCreatingBtn.addEventListener("click", () => setMode("image"));
startVideoBtn.addEventListener("click", () => goToStudio("video"));
introCardImage.addEventListener("click", () => goToStudio("image"));
introCardVideo.addEventListener("click", () => goToStudio("video"));

tabImage.addEventListener("click", () => setMode("image"));
tabVideo.addEventListener("click", () => setMode("video"));

bindDropzone(dropzone, photoInput, handleImageUpload);
bindDropzone(videoDropzone, videoInput, handleVideoUpload);
replacePhotoBtn.addEventListener("click", () => photoInput.click());
removePhotoBtn.addEventListener("click", clearSourcePhoto);
replaceVideoBtn.addEventListener("click", () => videoInput.click());
removeVideoBtn.addEventListener("click", clearSourceVideo);

textInput.addEventListener("input", queuePreview);
fontSelect.addEventListener("change", queuePreview);
densitySelect.addEventListener("change", queuePreview);

detailSelect.addEventListener("change", async () => {
  if (mode === "image" && photo && detailSelect.value !== "off") {
    analysis = await analyzePhoto(photo.source, photo.width, photo.height, detailSelect.value);
  }
  queuePreview();
});

letterSize.addEventListener("input", () => {
  letterSizeValue.textContent = `${letterSize.value} px`;
  queuePreview();
});

for (const radio of styleRadios) {
  radio.addEventListener("change", () => {
    customColorField.classList.toggle("hidden", getStyle() !== "custom");
    queuePreview();
  });
}

customColor.addEventListener("input", () => {
  customColorHex.textContent = customColor.value.toUpperCase();
  queuePreview();
});
bgColor.addEventListener("input", () => {
  bgColorHex.textContent = bgColor.value.toUpperCase();
  queuePreview();
});

for (const btn of swatches) {
  btn.addEventListener("click", () => {
    const color = btn.dataset.bg;
    if (!color) return;
    bgColor.value = color;
    bgColorHex.textContent = color.toUpperCase();
    queuePreview();
  });
}

removeBg.addEventListener("change", queuePreview);

sizeSelect.addEventListener("change", () => {
  updateSizeLabel();
  clearError();
  if (photo) {
    try {
      checkCanvasSize(photo.width, photo.height, sizeSelect.value);
    } catch (err) {
      if (err.smallerSizes) showError(err.message, err.smallerSizes);
    }
  }
});

videoFpsSelect.addEventListener("change", updateVideoEstimate);
videoDurationInput.addEventListener("input", updateVideoEstimate);

form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (mode === "video") {
    startVideoRender();
    return;
  }
  if (!photo) {
    showError("Please upload a JPG or PNG photo first.");
    return;
  }
  if (!getText()) {
    showError("Please enter your words (up to 200 characters).");
    textInput.focus();
    return;
  }
  renderPreview();
});

downloadBtn.addEventListener("click", downloadImage);
renderVideoBtn.addEventListener("click", startVideoRender);
cancelVideoBtn.addEventListener("click", () => {
  if (videoAbort) videoAbort.abort();
});
downloadVideoBtn.addEventListener("click", downloadVideo);

renderAgainBtn.addEventListener("click", () => {
  if (mode === "image") renderPreview();
  else startVideoRender();
});

exportDownloadBtn.addEventListener("click", () => {
  if (mode === "image") downloadImage();
  else downloadVideo();
});

drawExampleGallery();
updateTextStatus();
