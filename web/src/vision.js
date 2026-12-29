import { FaceLandmarker, FilesetResolver, ImageSegmenter } from "@mediapipe/tasks-vision";

let modelsPromise = null;

function publicUrl(path) {
  const base = import.meta.env.BASE_URL || "./";
  return new URL(path, new URL(base, window.location.href)).href;
}

async function loadModels() {
  if (!modelsPromise) {
    modelsPromise = (async () => {
      const wasmDir = publicUrl("wasm").replace(/\/$/, "");
      const vision = await FilesetResolver.forVisionTasks(wasmDir);

      // load sequentially on CPU so MediaPipe's global WASM setup never races or hits WebGL readback bugs
      const segmenter = await ImageSegmenter.createFromOptions(vision, {
        baseOptions: { modelAssetPath: publicUrl("models/selfie_segmenter.tflite"), delegate: "CPU" },
        runningMode: "IMAGE",
        outputConfidenceMasks: true,
        outputCategoryMask: false,
      });

      const landmarker = await FaceLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: publicUrl("models/face_landmarker.task"), delegate: "CPU" },
        runningMode: "IMAGE",
        numFaces: 3,
        minFaceDetectionConfidence: 0.45,
        minFacePresenceConfidence: 0.45,
      });

      return { segmenter, landmarker };
    })().catch((err) => {
      modelsPromise = null;
      throw err;
    });
  }
  return modelsPromise;
}

function shrinkImage(source, width, height, maxSide = 1024) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d").drawImage(source, 0, 0, w, h);
  return canvas;
}

function makeOval(landmarks, connections, padX, padY) {
  if (!landmarks || !connections || connections.length === 0) return null;

  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;

  for (const c of connections) {
    for (const pt of [landmarks[c.start], landmarks[c.end]]) {
      if (!pt) continue;
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
  }

  if (maxX <= minX || maxY <= minY) return null;

  return {
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
    rx: (maxX - minX) * 0.5 * padX,
    ry: (maxY - minY) * 0.5 * padY,
  };
}

function getFaceOvals(landmarker, canvas, detailLevel = "standard") {
  if (detailLevel === "off") return [];

  const padBoost = detailLevel === "high" ? 1.15 : 1.0;
  const result = landmarker.detect(canvas);
  const faces = result.faceLandmarks || [];
  const ovals = [];

  for (const landmarks of faces) {
    const leftEye = makeOval(landmarks, FaceLandmarker.FACE_LANDMARKS_LEFT_EYE, 1.65 * padBoost, 2.2 * padBoost);
    const rightEye = makeOval(landmarks, FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE, 1.65 * padBoost, 2.2 * padBoost);
    const mouth = makeOval(landmarks, FaceLandmarker.FACE_LANDMARKS_LIPS, 1.35 * padBoost, 1.45 * padBoost);
    if (leftEye) ovals.push(leftEye);
    if (rightEye) ovals.push(rightEye);
    if (mouth) ovals.push(mouth);
  }

  return ovals;
}

function smoothOvals(prevState, currOvals) {
  if (!currOvals || currOvals.length === 0) {
    if (prevState?.ovals?.length > 0 && prevState.missed < 3) {
      return { ovals: prevState.ovals, missed: prevState.missed + 1 };
    }
    return { ovals: [], missed: 0 };
  }

  if (!prevState?.ovals || prevState.ovals.length !== currOvals.length) {
    return { ovals: currOvals, missed: 0 };
  }

  // smooth oval positions between frames so finer facial letters don't jitter
  const blended = currOvals.map((o, idx) => {
    const p = prevState.ovals[idx];
    return {
      cx: p.cx * 0.6 + o.cx * 0.4,
      cy: p.cy * 0.6 + o.cy * 0.4,
      rx: p.rx * 0.6 + o.rx * 0.4,
      ry: p.ry * 0.6 + o.ry * 0.4,
    };
  });
  return { ovals: blended, missed: 0 };
}

function fixInvertedScores(scores, w, h, ovals) {
  if (!ovals || ovals.length === 0) return;

  const sample = (nx, ny) => {
    const x = Math.max(0, Math.min(w - 1, Math.round(nx * (w - 1))));
    const y = Math.max(0, Math.min(h - 1, Math.round(ny * (h - 1))));
    return scores[y * w + x];
  };

  // sample a 5x5 patch inside each detected eye/mouth oval so teeth/glints don't skew the mean
  let faceSum = 0;
  let faceSamples = 0;
  for (const o of ovals) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        faceSum += sample(o.cx + (dx / 4) * o.rx, o.cy + (dy / 4) * o.ry);
        faceSamples++;
      }
    }
  }
  const faceMean = faceSamples > 0 ? faceSum / faceSamples : 1;

  const outerPoints = [
    sample(0.03, 0.03),
    sample(0.97, 0.03),
    sample(0.03, 0.35),
    sample(0.97, 0.35),
  ];
  const outerMean = outerPoints.reduce((a, b) => a + b, 0) / outerPoints.length;

  let totalSum = 0;
  for (let i = 0; i < scores.length; i++) totalSum += scores[i];
  const overallMean = scores.length > 0 ? totalSum / scores.length : 0;

  if (faceMean < 0.5 && (outerMean > faceMean + 0.15 || overallMean > 0.15)) {
    for (let i = 0; i < scores.length; i++) {
      scores[i] = 1 - scores[i];
    }
  }
}

function getPersonMask(segmenter, canvas, ovals, prevScores = null) {
  const result = segmenter.segment(canvas);
  try {
    const masks = result.confidenceMasks;
    if (!masks || masks.length === 0) return { maskCanvas: null, scores: prevScores };

    const labels = segmenter.getLabels ? segmenter.getLabels() : [];
    let index = 0;
    if (masks.length > 1) {
      const personIdx = labels.findIndex((l) => /person|selfie|foreground/i.test(l || ""));
      index = personIdx >= 0 ? personIdx : masks.length - 1;
    }

    const mask = masks[index];
    const raw = mask.getAsFloat32Array();
    const w = mask.width;
    const h = mask.height;
    const isBackgroundLabel = masks.length === 1 && /background/i.test(labels[0] || "");

    const scores = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      scores[i] = isBackgroundLabel ? 1 - raw[i] : raw[i];
    }

    fixInvertedScores(scores, w, h, ovals);

    // blend gently with previous frame scores in video mode to reduce silhouette shimmer
    if (prevScores && prevScores.length === scores.length) {
      for (let i = 0; i < scores.length; i++) {
        scores[i] = prevScores[i] * 0.35 + scores[i] * 0.65;
      }
    }

    const out = document.createElement("canvas");
    out.width = w;
    out.height = h;
    const ctx = out.getContext("2d");
    const imgData = ctx.createImageData(w, h);
    const px = imgData.data;

    for (let i = 0; i < scores.length; i++) {
      const clamped = Math.max(0, Math.min(1, (scores[i] - 0.15) / 0.7));
      const p = i * 4;
      px[p] = 255;
      px[p + 1] = 255;
      px[p + 2] = 255;
      px[p + 3] = Math.round(clamped * 255);
    }

    ctx.putImageData(imgData, 0, 0);
    return { maskCanvas: out, scores };
  } finally {
    result.close();
  }
}

export async function analyzePhoto(source, width, height, detailLevel = "standard") {
  const small = shrinkImage(source, width, height, 1024);
  try {
    const { segmenter, landmarker } = await loadModels();
    const detailOvals = getFaceOvals(landmarker, small, detailLevel);
    const { maskCanvas } = getPersonMask(segmenter, small, detailOvals);

    return {
      personMaskCanvas: maskCanvas,
      detailOvals,
      faceCount: Math.floor(detailOvals.length / 3),
    };
  } finally {
    small.width = 0;
    small.height = 0;
  }
}

export async function analyzeVideoFrame(frameCanvas, prevState, { removeBg, detailLevel }) {
  const { segmenter, landmarker } = await loadModels();
  const small = shrinkImage(frameCanvas, frameCanvas.width, frameCanvas.height, 640);

  try {
    const rawOvals = getFaceOvals(landmarker, small, detailLevel);
    const ovalState = smoothOvals(prevState?.ovalState, rawOvals);

    let maskCanvas = null;
    let scores = prevState?.scores || null;
    if (removeBg) {
      const seg = getPersonMask(segmenter, small, ovalState.ovals, prevState?.scores);
      maskCanvas = seg.maskCanvas;
      scores = seg.scores;
    }

    return {
      personMaskCanvas: maskCanvas,
      detailOvals: ovalState.ovals,
      nextState: { ovalState, scores },
    };
  } finally {
    small.width = 0;
    small.height = 0;
  }
}
