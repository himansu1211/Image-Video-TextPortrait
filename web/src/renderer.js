import { ensureFontLoaded } from "./fonts.js";

export const OUTPUT_SIZES = {
  screen: { key: "screen", label: "Screen (2000 px)", longestSide: 2000 },
  a4: { key: "a4", label: "A4 (3508 px, 300 dpi)", longestSide: 3508 },
  a3: { key: "a3", label: "A3 (4961 px, 300 dpi)", longestSide: 4961 },
  a2: { key: "a2", label: "A2 (7016 px, 300 dpi)", longestSide: 7016 },
};

export const DENSITY_PRESETS = {
  tight: { lineMult: 0.94, gap: " " },
  normal: { lineMult: 1.12, gap: " " },
  loose: { lineMult: 1.34, gap: "   " },
};

export const DETAIL_LEVELS = {
  off: 1.0,
  standard: 0.5,
  high: 0.38,
};

const SIZE_ORDER = ["a2", "a3", "a4", "screen"];

export function getTargetSize(origWidth, origHeight, longestSide) {
  const scale = longestSide / Math.max(origWidth, origHeight);
  return {
    width: Math.max(1, Math.round(origWidth * scale)),
    height: Math.max(1, Math.round(origHeight * scale)),
  };
}

export function freeCanvas(canvas) {
  if (canvas) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

// allocate a canvas and write+read a corner pixel to verify the browser actually gave it memory
export function makeCanvas(width, height) {
  let canvas;
  try {
    canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    if (canvas.width !== width || canvas.height !== height) return null;

    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.fillStyle = "#123456";
    ctx.fillRect(width - 1, height - 1, 1, 1);
    const px = ctx.getImageData(width - 1, height - 1, 1, 1).data;
    if (px[0] !== 0x12 || px[1] !== 0x34 || px[2] !== 0x56 || px[3] !== 255) {
      freeCanvas(canvas);
      return null;
    }
    ctx.clearRect(width - 1, height - 1, 1, 1);
    return canvas;
  } catch {
    freeCanvas(canvas);
    return null;
  }
}

function getSmallerSupportedSizes(origWidth, origHeight, failedKey) {
  const start = Math.max(0, SIZE_ORDER.indexOf(failedKey) + 1);
  const supported = [];

  for (let i = start; i < SIZE_ORDER.length; i++) {
    const spec = OUTPUT_SIZES[SIZE_ORDER[i]];
    const dims = getTargetSize(origWidth, origHeight, spec.longestSide);
    const probe = makeCanvas(dims.width, dims.height);
    if (probe) {
      freeCanvas(probe);
      supported.push({ ...spec, ...dims });
    }
  }
  return supported;
}

function makeSizeError(sizeKey, width, height, smallerSizes) {
  const label = OUTPUT_SIZES[sizeKey]?.label || sizeKey;
  const err = new Error(
    `This browser or device cannot create a ${width} × ${height} px canvas for ${label}. Choose a smaller download size below.`
  );
  err.smallerSizes = smallerSizes;
  return err;
}

export function checkCanvasSize(origWidth, origHeight, sizeKey) {
  const spec = OUTPUT_SIZES[sizeKey] || OUTPUT_SIZES.screen;
  const dims = getTargetSize(origWidth, origHeight, spec.longestSide);
  const probe = makeCanvas(dims.width, dims.height);
  if (probe) {
    freeCanvas(probe);
    return dims;
  }
  throw makeSizeError(sizeKey, dims.width, dims.height, getSmallerSupportedSizes(origWidth, origHeight, sizeKey));
}

function parseColor(hex, fallback) {
  const clean = (hex || "").trim().replace(/^#/, "");
  const full = clean.length === 3 ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2] : clean;
  if (full.length !== 6) return fallback;

  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return fallback;
  return [r, g, b];
}

function brightness(rgb) {
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
}

export function drawTextGrid(ctx, fontFamily, fontPx, text, boxX, boxY, boxW, boxH, density = "normal") {
  const preset = DENSITY_PRESETS[density] || DENSITY_PRESETS.normal;
  const phrase = `${text}${preset.gap}`;
  ctx.font = `700 ${fontPx}px "${fontFamily}", "Noto Sans", sans-serif`;
  ctx.textBaseline = "top";
  ctx.fillStyle = "#ffffff";

  const phraseW = Math.max(1, ctx.measureText(phrase).width);
  const lineH = Math.max(1, Math.round(fontPx * preset.lineMult));
  const shiftStep = Math.max(fontPx, Math.round(phraseW * 0.37));
  const line = phrase.repeat(Math.ceil((boxW + phraseW * 2) / phraseW) + 2);

  const topOffset = -Math.round(fontPx * 0.15);
  const firstRow = Math.max(0, Math.floor((boxY - topOffset) / lineH) - 1);
  const lastRow = Math.ceil((boxY + boxH - topOffset) / lineH) + 1;

  for (let row = firstRow; row <= lastRow; row++) {
    const y = topOffset + row * lineH - boxY;
    const shift = (row * shiftStep) % phraseW;
    // keep shifted text aligned with the full-canvas grid even inside a cropped box
    const skip = Math.floor((boxX + shift) / phraseW);
    const x = -shift + skip * phraseW - boxX;
    ctx.fillText(line, x, y);
  }
}

export function createCoarseTextCanvas(width, height, text, fontFamily, fontPx, density = "normal") {
  const canvas = makeCanvas(width, height);
  if (!canvas) return null;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, width, height);
  drawTextGrid(ctx, fontFamily, fontPx, text, 0, 0, width, height, density);
  return canvas;
}

function drawSoftOval(ctx, oval, offsetX, offsetY) {
  const maxR = Math.max(1, oval.rx, oval.ry);
  ctx.save();
  ctx.translate(oval.cx - offsetX, oval.cy - offsetY);
  ctx.scale(oval.rx / maxR, oval.ry / maxR);
  const grad = ctx.createRadialGradient(0, 0, maxR * 0.42, 0, 0, maxR);
  grad.addColorStop(0, "rgba(255, 255, 255, 1)");
  grad.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, maxR, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawFineDetail(maskCtx, width, height, text, fontFamily, fontPx, detailOvals, density, detailLevel) {
  const scale = DETAIL_LEVELS[detailLevel] ?? 0.5;
  const ovals = detailOvals.map((o) => ({
    cx: o.cx * width,
    cy: o.cy * height,
    rx: Math.max(4, o.rx * width),
    ry: Math.max(4, o.ry * height),
  }));

  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  for (const o of ovals) {
    minX = Math.min(minX, Math.floor(o.cx - o.rx));
    minY = Math.min(minY, Math.floor(o.cy - o.ry));
    maxX = Math.max(maxX, Math.ceil(o.cx + o.rx));
    maxY = Math.max(maxY, Math.ceil(o.cy + o.ry));
  }

  minX = Math.max(0, minX);
  minY = Math.max(0, minY);
  maxX = Math.min(width, maxX);
  maxY = Math.min(height, maxY);

  const boxW = maxX - minX;
  const boxH = maxY - minY;
  if (boxW <= 0 || boxH <= 0) return;

  maskCtx.save();
  maskCtx.globalCompositeOperation = "destination-out";
  for (const o of ovals) drawSoftOval(maskCtx, o, 0, 0);
  maskCtx.restore();

  const fineCanvas = makeCanvas(boxW, boxH);
  const ovalCanvas = makeCanvas(boxW, boxH);
  if (!fineCanvas || !ovalCanvas) {
    freeCanvas(fineCanvas);
    freeCanvas(ovalCanvas);
    return;
  }

  try {
    const fineCtx = fineCanvas.getContext("2d");
    const ovalCtx = ovalCanvas.getContext("2d");
    const finePx = Math.max(7, Math.round(fontPx * scale));

    drawTextGrid(fineCtx, fontFamily, finePx, text, minX, minY, boxW, boxH, density);
    for (const o of ovals) drawSoftOval(ovalCtx, o, minX, minY);

    fineCtx.save();
    fineCtx.globalCompositeOperation = "destination-in";
    fineCtx.drawImage(ovalCanvas, 0, 0);
    fineCtx.restore();

    maskCtx.save();
    maskCtx.globalCompositeOperation = "lighter";
    maskCtx.drawImage(fineCanvas, minX, minY);
    maskCtx.restore();
  } finally {
    freeCanvas(fineCanvas);
    freeCanvas(ovalCanvas);
  }
}

function applyStyle(ctx, width, height, style, customColor, background) {
  if (style === "photo") return;

  const fg = parseColor(customColor, [255, 255, 255]);
  const bg = parseColor(background, [0, 0, 0]);
  const lightInk = brightness(fg) > brightness(bg);

  const chunkSize = 256;
  for (let y = 0; y < height; y += chunkSize) {
    const h = Math.min(chunkSize, height - y);
    const imgData = ctx.getImageData(0, y, width, h);
    const px = imgData.data;

    for (let i = 0; i < px.length; i += 4) {
      const lum = (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255;

      if (style === "bw") {
        const gray = Math.round(lum * 255);
        px[i] = gray;
        px[i + 1] = gray;
        px[i + 2] = gray;
      } else if (style === "custom") {
        const weight = lightInk ? Math.min(1, lum * 1.05) : Math.min(1, (1 - lum) * 1.05);
        const inv = 1 - weight;
        px[i] = Math.round(bg[0] * inv + fg[0] * weight);
        px[i + 1] = Math.round(bg[1] * inv + fg[1] * weight);
        px[i + 2] = Math.round(bg[2] * inv + fg[2] * weight);
      }
    }

    ctx.putImageData(imgData, 0, y);
  }
}

// reusable frame compositor shared by both Image Portrait and Video Portrait
export function compositePortraitFrame({
  source,
  resultCanvas,
  maskCanvas,
  coarseCanvas = null,
  width,
  height,
  text,
  fontFamily,
  fontPx,
  density = "normal",
  detailLevel = "standard",
  style = "photo",
  customColor = "#38bdf8",
  background = "#000000",
  ovals = null,
  personMask = null,
}) {
  const ctx = resultCanvas.getContext("2d");
  const maskCtx = maskCanvas.getContext("2d");

  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, width, height);
  applyStyle(ctx, width, height, style, customColor, background);

  maskCtx.clearRect(0, 0, width, height);
  if (coarseCanvas) {
    maskCtx.drawImage(coarseCanvas, 0, 0);
  } else {
    drawTextGrid(maskCtx, fontFamily, fontPx, text, 0, 0, width, height, density);
  }

  if (detailLevel !== "off" && ovals && ovals.length > 0) {
    drawFineDetail(maskCtx, width, height, text, fontFamily, fontPx, ovals, density, detailLevel);
  }

  if (personMask) {
    maskCtx.save();
    maskCtx.globalCompositeOperation = "destination-in";
    maskCtx.drawImage(personMask, 0, 0, width, height);
    maskCtx.restore();
  }

  ctx.save();
  ctx.globalCompositeOperation = "destination-in";
  ctx.drawImage(maskCanvas, 0, 0);
  ctx.globalCompositeOperation = "destination-over";
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

export async function renderPortrait({
  source,
  origWidth,
  origHeight,
  analysis,
  text,
  fontChoice = "clean",
  letterSize = 24,
  density = "normal",
  style = "photo",
  customColor = "#38bdf8",
  background = "#000000",
  removeBg = true,
  detailLevel = "standard",
  sizeKey = "screen",
  longestSideOverride = null,
  asBlob = false,
}) {
  const cleanText = (text || "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!cleanText) {
    throw new Error("Please enter some text for the portrait.");
  }

  const sizeSpec = OUTPUT_SIZES[sizeKey] || OUTPUT_SIZES.screen;
  const targetLongest = longestSideOverride || sizeSpec.longestSide;
  const { width, height } = getTargetSize(origWidth, origHeight, targetLongest);
  const scaledPx = Math.max(10, Math.round(letterSize * (targetLongest / 2000)));

  const font = await ensureFontLoaded(fontChoice, cleanText, scaledPx);

  const resultCanvas = makeCanvas(width, height);
  const maskCanvas = resultCanvas ? makeCanvas(width, height) : null;
  if (!resultCanvas || !maskCanvas) {
    freeCanvas(resultCanvas);
    freeCanvas(maskCanvas);
    throw makeSizeError(sizeKey, width, height, getSmallerSupportedSizes(origWidth, origHeight, sizeKey));
  }

  try {
    compositePortraitFrame({
      source,
      resultCanvas,
      maskCanvas,
      width,
      height,
      text: cleanText,
      fontFamily: font.family,
      fontPx: scaledPx,
      density,
      detailLevel,
      style,
      customColor,
      background,
      ovals: detailLevel !== "off" ? analysis?.detailOvals : null,
      personMask: removeBg ? analysis?.personMaskCanvas : null,
    });

    freeCanvas(maskCanvas);

    if (!asBlob) {
      return { canvas: resultCanvas, width, height, font };
    }

    const blob = await new Promise((resolve) => resultCanvas.toBlob(resolve, "image/png"));
    freeCanvas(resultCanvas);

    if (!blob) {
      throw makeSizeError(sizeKey, width, height, getSmallerSupportedSizes(origWidth, origHeight, sizeKey));
    }

    return { blob, width, height, font };
  } catch (err) {
    freeCanvas(resultCanvas);
    freeCanvas(maskCanvas);
    if (err.smallerSizes) throw err;

    const smaller = getSmallerSupportedSizes(origWidth, origHeight, sizeKey);
    if (smaller.length > 0 && /memory|canvas|allocation|size/i.test(err.message || "")) {
      throw makeSizeError(sizeKey, width, height, smaller);
    }
    throw err;
  }
}
