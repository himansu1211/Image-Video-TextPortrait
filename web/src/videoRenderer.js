import { ArrayBufferTarget, Muxer } from "mp4-muxer";
import { ensureFontLoaded } from "./fonts.js";
import {
  compositePortraitFrame,
  createCoarseTextCanvas,
  freeCanvas,
  makeCanvas,
} from "./renderer.js";
import { seekVideoFrame } from "./videoLoader.js";
import { analyzeVideoFrame } from "./vision.js";

export const VIDEO_SIZES = {
  "480p": { key: "480p", label: "480p (854 px)", longestSide: 854 },
  "720p": { key: "720p", label: "720p (1280 px)", longestSide: 1280 },
  "1080p": { key: "1080p", label: "1080p (1920 px)", longestSide: 1920 },
};

export function getEvenVideoSize(origW, origH, sizeKey) {
  const longest = (VIDEO_SIZES[sizeKey] || VIDEO_SIZES["720p"]).longestSide;
  const scale = longest / Math.max(origW, origH);
  return {
    width: Math.max(2, Math.round((origW * scale) / 2) * 2),
    height: Math.max(2, Math.round((origH * scale) / 2) * 2),
  };
}

function checkAborted(signal) {
  if (signal?.aborted) {
    throw new DOMException("Video rendering cancelled.", "AbortError");
  }
}

async function pickAvcConfig(width, height, fps) {
  if (typeof VideoEncoder !== "function") return null;
  const bitrate = width * height >= 1280 * 720 ? 5_000_000 : 2_500_000;
  const codecs = ["avc1.4d002a", "avc1.640028", "avc1.42001f"];

  for (const codec of codecs) {
    try {
      const config = { codec, width, height, bitrate, framerate: fps };
      const support = await VideoEncoder.isConfigSupported(config);
      if (support.supported) return support.config || config;
    } catch {
      // try next profile
    }
  }
  return null;
}

async function tryDecodeAudio(file, maxDuration) {
  if (typeof AudioEncoder !== "function") return null;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;

  let ctx;
  try {
    ctx = new AudioCtx();
    const bytes = await file.arrayBuffer();
    const buffer = await ctx.decodeAudioData(bytes);
    if (!buffer || buffer.numberOfChannels === 0 || buffer.length === 0) return null;

    const channels = Math.min(2, buffer.numberOfChannels);
    const sampleRate = buffer.sampleRate;
    const config = {
      codec: "mp4a.40.2",
      sampleRate,
      numberOfChannels: channels,
      bitrate: 128_000,
    };
    const support = await AudioEncoder.isConfigSupported(config);
    if (!support.supported) return null;

    const maxSamples = Math.min(buffer.length, Math.round(maxDuration * sampleRate));
    return { buffer, channels, sampleRate, maxSamples, config };
  } catch {
    return null;
  } finally {
    if (ctx) {
      await ctx.close().catch(() => {});
    }
  }
}

async function encodeAudioTrack(audioInfo, muxer) {
  const { buffer, channels, sampleRate, maxSamples, config } = audioInfo;
  let encoderError = null;
  const encoder = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (err) => {
      encoderError = err;
    },
  });
  encoder.configure(config);

  const chunkFrames = 4096;
  for (let offset = 0; offset < maxSamples; offset += chunkFrames) {
    if (encoderError) throw encoderError;
    const frames = Math.min(chunkFrames, maxSamples - offset);
    const planar = new Float32Array(frames * channels);
    for (let ch = 0; ch < channels; ch++) {
      const channelData = buffer.getChannelData(ch);
      planar.set(channelData.subarray(offset, offset + frames), ch * frames);
    }

    const data = new AudioData({
      format: "f32-planar",
      sampleRate,
      numberOfFrames: frames,
      numberOfChannels: channels,
      timestamp: Math.round((offset / sampleRate) * 1_000_000),
      data: planar,
    });
    encoder.encode(data);
    data.close();
  }

  await encoder.flush();
  encoder.close();
  if (encoderError) throw encoderError;
}

async function encodeWithWebCodecs({
  video,
  file,
  width,
  height,
  fps,
  totalFrames,
  renderDuration,
  keepAudio,
  renderOneFrame,
  onProgress,
  abortSignal,
}) {
  const avcConfig = await pickAvcConfig(width, height, fps);
  if (!avcConfig) return null;

  const audioInfo = keepAudio ? await tryDecodeAudio(file, renderDuration) : null;
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    fastStart: "in-memory",
    video: { codec: "avc", width, height, frameRate: fps },
    audio: audioInfo
      ? { codec: "aac", numberOfChannels: audioInfo.channels, sampleRate: audioInfo.sampleRate }
      : undefined,
  });

  let encoderError = null;
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => {
      encoderError = err;
    },
  });
  videoEncoder.configure(avcConfig);

  const frameDurationUs = Math.round(1_000_000 / fps);

  try {
    for (let i = 0; i < totalFrames; i++) {
      checkAborted(abortSignal);
      if (encoderError) throw encoderError;

      const canvas = await renderOneFrame(i);
      const frame = new VideoFrame(canvas, {
        timestamp: i * frameDurationUs,
        duration: frameDurationUs,
      });

      while (videoEncoder.encodeQueueSize > 4) {
        checkAborted(abortSignal);
        await new Promise((r) => setTimeout(r, 10));
      }

      videoEncoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
      frame.close();

      if (onProgress) onProgress({ frame: i + 1, totalFrames, phase: "rendering" });
      // yield to the browser so progress updates and Cancel stays responsive
      await new Promise((r) => setTimeout(r, 0));
    }

    await videoEncoder.flush();
    if (encoderError) throw encoderError;

    if (audioInfo) {
      if (onProgress) onProgress({ frame: totalFrames, totalFrames, phase: "audio" });
      await encodeAudioTrack(audioInfo, muxer);
    }

    muxer.finalize();
    return {
      blob: new Blob([target.buffer], { type: "video/mp4" }),
      ext: "mp4",
      mimeType: "video/mp4",
      hasAudio: Boolean(audioInfo),
      audioSkipped: keepAudio && !audioInfo,
      encoderType: "WebCodecs MP4",
    };
  } finally {
    if (videoEncoder.state !== "closed") {
      videoEncoder.close();
    }
  }
}

function pickRecorderMime() {
  if (typeof MediaRecorder !== "function") return null;
  const candidates = [
    { mime: "video/mp4", ext: "mp4" },
    { mime: "video/webm;codecs=vp9", ext: "webm" },
    { mime: "video/webm;codecs=vp8", ext: "webm" },
    { mime: "video/webm", ext: "webm" },
  ];
  for (const item of candidates) {
    if (MediaRecorder.isTypeSupported(item.mime)) return item;
  }
  return null;
}

async function encodeWithMediaRecorder({
  width,
  height,
  fps,
  totalFrames,
  renderOneFrame,
  onProgress,
  abortSignal,
}) {
  const mimeChoice = pickRecorderMime();
  if (!mimeChoice || typeof HTMLCanvasElement.prototype.captureStream !== "function") {
    throw new Error("This browser does not support WebCodecs or MediaRecorder video encoding.");
  }

  // pre-render frames so slow processing doesn't distort MediaRecorder playback speed
  const frames = [];
  try {
    for (let i = 0; i < totalFrames; i++) {
      checkAborted(abortSignal);
      const canvas = await renderOneFrame(i);
      frames.push(await createImageBitmap(canvas));
      if (onProgress) onProgress({ frame: i + 1, totalFrames, phase: "rendering" });
      await new Promise((r) => setTimeout(r, 0));
    }

    const recCanvas = makeCanvas(width, height);
    const recCtx = recCanvas.getContext("2d");
    const stream = recCanvas.captureStream(0);
    const track = stream.getVideoTracks()[0];

    const chunks = [];
    const recorder = new MediaRecorder(stream, {
      mimeType: mimeChoice.mime,
      videoBitsPerSecond: 3_000_000,
    });
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    const done = new Promise((resolve, reject) => {
      recorder.onstop = resolve;
      recorder.onerror = () => reject(new Error("MediaRecorder failed while encoding video."));
    });

    recorder.start();
    const stepMs = 1000 / fps;
    for (let i = 0; i < frames.length; i++) {
      checkAborted(abortSignal);
      recCtx.drawImage(frames[i], 0, 0, width, height);
      if (typeof track.requestFrame === "function") track.requestFrame();
      if (onProgress) onProgress({ frame: i + 1, totalFrames, phase: "encoding" });
      await new Promise((r) => setTimeout(r, stepMs));
    }

    recorder.stop();
    await done;
    freeCanvas(recCanvas);

    return {
      blob: new Blob(chunks, { type: mimeChoice.mime }),
      ext: mimeChoice.ext,
      mimeType: mimeChoice.mime,
      hasAudio: false,
      audioSkipped: true,
      encoderType: "MediaRecorder",
    };
  } finally {
    for (const bmp of frames) bmp.close();
  }
}

export async function renderVideoPortrait({
  file,
  videoMeta,
  text,
  fontChoice = "clean",
  letterSize = 24,
  density = "normal",
  style = "photo",
  customColor = "#38bdf8",
  background = "#000000",
  removeBg = true,
  detailLevel = "standard",
  videoSize = "720p",
  fps = 15,
  duration = 5,
  keepAudio = true,
  onProgress,
  onFramePreview,
  abortSignal,
}) {
  const cleanText = (text || "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!cleanText) {
    throw new Error("Please enter some text for the video portrait.");
  }

  const { width, height } = getEvenVideoSize(videoMeta.width, videoMeta.height, videoSize);
  const safeFps = Math.max(5, Math.min(30, Math.round(fps)));
  const renderDuration = Math.max(0.2, Math.min(Number(duration) || 5, videoMeta.duration, 30));
  const totalFrames = Math.max(1, Math.round(renderDuration * safeFps));
  const scaledPx = Math.max(9, Math.round(letterSize * (Math.max(width, height) / 2000)));

  const font = await ensureFontLoaded(fontChoice, cleanText, scaledPx);

  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = videoMeta.url;

  await new Promise((resolve, reject) => {
    video.onloadeddata = resolve;
    video.onerror = () => reject(new Error("Could not read frames from the selected video."));
  });

  const frameCanvas = makeCanvas(width, height);
  const maskCanvas = makeCanvas(width, height);
  const resultCanvas = makeCanvas(width, height);
  // pre-render the base text grid once so words stay steady across all frames
  const coarseCanvas = createCoarseTextCanvas(width, height, cleanText, font.family, scaledPx, density);

  if (!frameCanvas || !maskCanvas || !resultCanvas || !coarseCanvas) {
    freeCanvas(frameCanvas);
    freeCanvas(maskCanvas);
    freeCanvas(resultCanvas);
    freeCanvas(coarseCanvas);
    throw new Error(`Could not allocate ${width} × ${height} px canvases for video rendering. Try 480p.`);
  }

  let visionState = null;

  const renderOneFrame = async (idx) => {
    checkAborted(abortSignal);
    await seekVideoFrame(video, idx / safeFps);
    checkAborted(abortSignal);

    const fCtx = frameCanvas.getContext("2d");
    fCtx.drawImage(video, 0, 0, width, height);

    let ovals = null;
    let personMask = null;
    if (removeBg || detailLevel !== "off") {
      const analyzed = await analyzeVideoFrame(frameCanvas, visionState, { removeBg, detailLevel });
      visionState = analyzed.nextState;
      ovals = analyzed.detailOvals;
      personMask = analyzed.personMaskCanvas;
    }

    try {
      compositePortraitFrame({
        source: frameCanvas,
        resultCanvas,
        maskCanvas,
        coarseCanvas,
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
        ovals,
        personMask,
      });
    } finally {
      freeCanvas(personMask);
    }

    if (onFramePreview) onFramePreview(resultCanvas);
    return resultCanvas;
  };

  try {
    const webCodecsResult = await encodeWithWebCodecs({
      video,
      file,
      width,
      height,
      fps: safeFps,
      totalFrames,
      renderDuration,
      keepAudio,
      renderOneFrame,
      onProgress,
      abortSignal,
    });

    const out =
      webCodecsResult ||
      (await encodeWithMediaRecorder({
        width,
        height,
        fps: safeFps,
        totalFrames,
        renderOneFrame,
        onProgress,
        abortSignal,
      }));

    return { ...out, width, height, fps: safeFps, totalFrames, font };
  } finally {
    video.src = "";
    freeCanvas(frameCanvas);
    freeCanvas(maskCanvas);
    freeCanvas(resultCanvas);
    freeCanvas(coarseCanvas);
  }
}
