export const MAX_FILE_BYTES = 10 * 1024 * 1024;

function loadWithImgTag(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read that file as a JPG or PNG photo."));
    };
    img.src = url;
  });
}

// check file type/size and decode with EXIF rotation fixed
export async function loadOrientedPhoto(file) {
  if (!file) {
    throw new Error("Please select a JPG or PNG photo.");
  }

  const name = (file.name || "").toLowerCase();
  const type = (file.type || "").toLowerCase();

  if (name.endsWith(".heic") || name.endsWith(".heif") || type === "image/heic" || type === "image/heif") {
    throw new Error("HEIC photos are not supported. Please convert the photo to JPG or PNG.");
  }

  const isJpgOrPng =
    type === "image/jpeg" ||
    type === "image/png" ||
    name.endsWith(".jpg") ||
    name.endsWith(".jpeg") ||
    name.endsWith(".png");

  if (!isJpgOrPng) {
    throw new Error("Please upload a JPG or PNG image file.");
  }
  if (file.size === 0) {
    throw new Error("The selected photo file is empty.");
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error("Photo is larger than the 10 MB limit. Please choose a smaller file.");
  }

  let source;
  if (typeof createImageBitmap === "function") {
    try {
      source = await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      source = await loadWithImgTag(file);
    }
  } else {
    source = await loadWithImgTag(file);
  }

  const width = source.width || source.naturalWidth;
  const height = source.height || source.naturalHeight;

  if (!width || !height) {
    if (typeof source.close === "function") source.close();
    throw new Error("Could not read image dimensions from that file.");
  }

  return { source, width, height };
}
