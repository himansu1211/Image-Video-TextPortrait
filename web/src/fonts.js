const HINDI_RE = /[\u0900-\u097F]/;

export const FONTS = {
  clean: { key: "clean", family: "Noto Sans", file: "NotoSans.ttf" },
  classic: { key: "classic", family: "Playfair Display", file: "PlayfairDisplay.ttf" },
  handwriting: { key: "handwriting", family: "Caveat", file: "Caveat.ttf" },
  hindi: { key: "hindi", family: "Noto Sans Devanagari", file: "NotoSansDevanagari.ttf" },
};

const loadingMap = new Map();

function fontUrl(file) {
  const base = import.meta.env.BASE_URL || "./";
  return new URL(`fonts/${file}`, new URL(base, window.location.href)).href;
}

export function containsDevanagari(text) {
  return HINDI_RE.test(text || "");
}

function pickFont(choice, text) {
  if (containsDevanagari(text)) return FONTS.hindi;
  return FONTS[choice] || FONTS.clean;
}

async function loadFont(spec) {
  if (!loadingMap.has(spec.key)) {
    const task = (async () => {
      const face = new FontFace(spec.family, `url("${fontUrl(spec.file)}")`, {
        weight: "100 900",
        style: "normal",
      });
      const loaded = await face.load();
      document.fonts.add(loaded);
      await document.fonts.ready;
    })();
    loadingMap.set(spec.key, task);
  }

  try {
    await loadingMap.get(spec.key);
  } catch (err) {
    loadingMap.delete(spec.key);
    throw new Error(`Could not load font "${spec.family}": ${err.message}`);
  }
}

// load the font before drawing on canvas so text never falls back to system default
export async function ensureFontLoaded(choice, text, samplePx = 32) {
  const spec = pickFont(choice, text);
  await loadFont(spec);
  if (spec.key === "hindi") {
    // keep Noto Sans ready for English letters mixed inside Hindi text
    await loadFont(FONTS.clean);
  }

  await document.fonts.load(`700 ${Math.max(12, Math.round(samplePx))}px "${spec.family}"`, text || "A");
  return spec;
}
