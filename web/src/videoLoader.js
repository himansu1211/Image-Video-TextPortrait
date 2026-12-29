export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;

const ALLOWED_VIDEO_TYPES = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
]);

function isSupportedVideo(file) {
  const name = (file.name || "").toLowerCase();
  const type = (file.type || "").toLowerCase();
  if (ALLOWED_VIDEO_TYPES.has(type)) return true;
  return name.endsWith(".mp4") || name.endsWith(".webm") || name.endsWith(".mov");
}

export function loadVideoMetadata(file) {
  if (!file) {
    return Promise.reject(new Error("Please select an MP4, WebM, or MOV video."));
  }
  if (!isSupportedVideo(file)) {
    return Promise.reject(new Error("Unsupported video format. Please upload an MP4, WebM, or MOV file."));
  }
  if (file.size === 0) {
    return Promise.reject(new Error("The selected video file is empty."));
  }
  if (file.size > MAX_VIDEO_BYTES) {
    return Promise.reject(new Error("Video is larger than the 100 MB limit. Please choose a smaller file."));
  }

  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;

    const cleanupListeners = () => {
      video.onloadeddata = null;
      video.onerror = null;
    };

    video.onloadeddata = () => {
      cleanupListeners();
      const width = video.videoWidth;
      const height = video.videoHeight;
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      if (!width || !height || duration <= 0) {
        URL.revokeObjectURL(url);
        reject(new Error("Could not read valid dimensions or duration from that video."));
        return;
      }
      resolve({ url, width, height, duration, fileName: file.name, fileSize: file.size });
    };

    video.onerror = () => {
      cleanupListeners();
      URL.revokeObjectURL(url);
      reject(new Error("Could not decode that video in this browser. Try an MP4 (H.264) or WebM file."));
    };

    video.src = url;
  });
}

export function seekVideoFrame(video, timeSec) {
  return new Promise((resolve, reject) => {
    const target = Math.max(0, Math.min(timeSec, Math.max(0, (video.duration || 0) - 0.005)));
    if (Math.abs(video.currentTime - target) < 0.002 && video.readyState >= 2) {
      resolve();
      return;
    }

    let timer = null;
    const onSeeked = () => {
      clearTimeout(timer);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onErr);
      resolve();
    };
    const onErr = () => {
      clearTimeout(timer);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onErr);
      reject(new Error("Failed while reading a video frame."));
    };

    timer = setTimeout(() => {
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onErr);
      if (video.readyState >= 2) {
        resolve();
      } else {
        reject(new Error("Timed out waiting for video frame seek."));
      }
    }, 5000);

    video.addEventListener("seeked", onSeeked);
    video.addEventListener("error", onErr);
    video.currentTime = target;
  });
}
