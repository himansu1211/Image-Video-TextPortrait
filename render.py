import io
import re
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageOps
from rembg import remove

FONTS_DIR = Path(__file__).resolve().parent / "fonts"

FONT_FILES = {
    "clean": FONTS_DIR / "NotoSans.ttf",
    "classic": FONTS_DIR / "PlayfairDisplay.ttf",
    "handwriting": FONTS_DIR / "Caveat.ttf",
    "hindi": FONTS_DIR / "NotoSansDevanagari.ttf",
}

SIZE_LIMITS = {
    "screen": 2000,
    "a4": 3508,
    "a3": 4961,
    "a2": 7016,
}

DENSITY_PRESETS = {
    "tight": {"line_mult": 0.94, "gap": " "},
    "normal": {"line_mult": 1.12, "gap": " "},
    "loose": {"line_mult": 1.34, "gap": "   "},
}

DETAIL_LEVELS = {
    "off": {"scale": 1.0, "eye_pad": 0.0, "mouth_pad": 0.0},
    "standard": {"scale": 0.5, "eye_pad": 1.0, "mouth_pad": 1.0},
    "high": {"scale": 0.38, "eye_pad": 1.15, "mouth_pad": 1.15},
}

HINDI_CHARS = re.compile(r"[\u0900-\u097F]")


def has_hindi(text):
    return bool(HINDI_CHARS.search(text))


def parse_color(hex_str, fallback):
    s = (hex_str or "").strip().lstrip("#")
    if len(s) == 3:
        s = s[0] * 2 + s[1] * 2 + s[2] * 2
    if len(s) != 6:
        return fallback
    try:
        return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))
    except ValueError:
        return fallback


def brightness(rgb):
    return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255.0


def person_alpha(img):
    # run rembg on a smaller copy to save memory
    w, h = img.size
    scale = min(1.0, 1024 / max(w, h))
    if scale < 1.0:
        small = img.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.Resampling.LANCZOS)
    else:
        small = img

    mask = remove(small, only_mask=True).convert("L")
    if mask.size != img.size:
        mask = mask.resize(img.size, Image.Resampling.BILINEAR)
    return mask


def detail_region(img, detail_level="standard"):
    if detail_level == "off":
        return None
    if not hasattr(cv2, "CascadeClassifier") or not hasattr(cv2, "data"):
        return None

    cfg = DETAIL_LEVELS.get(detail_level, DETAIL_LEVELS["standard"])

    # shrink before face detection so haar cascade runs fast
    w, h = img.size
    scale = min(1.0, 1000 / max(w, h))
    sw = max(1, round(w * scale))
    sh = max(1, round(h * scale))
    small = img.resize((sw, sh), Image.Resampling.BILINEAR)

    gray = cv2.cvtColor(np.asarray(small), cv2.COLOR_RGB2GRAY)
    gray = cv2.equalizeHist(gray)

    cascade_file = Path(cv2.data.haarcascades) / "haarcascade_frontalface_default.xml"
    detector = cv2.CascadeClassifier(str(cascade_file))
    if detector.empty():
        return None

    faces = detector.detectMultiScale(
        gray,
        scaleFactor=1.1,
        minNeighbors=5,
        minSize=(max(32, sw // 12), max(32, sh // 12)),
    )
    if len(faces) == 0:
        return None

    region = Image.new("L", img.size, 0)
    draw = ImageDraw.Draw(region)

    for fx, fy, fw, fh in faces:
        x0 = fx / scale
        y0 = fy / scale
        bw = fw / scale
        bh = fh / scale

        eye_extra = (cfg["eye_pad"] - 1.0) * 0.04
        mouth_extra = (cfg["mouth_pad"] - 1.0) * 0.04

        draw.ellipse(
            [
                x0 + bw * (0.14 - eye_extra),
                y0 + bh * (0.24 - eye_extra),
                x0 + bw * (0.86 + eye_extra),
                y0 + bh * (0.50 + eye_extra),
            ],
            fill=255,
        )
        draw.ellipse(
            [
                x0 + bw * (0.24 - mouth_extra),
                y0 + bh * (0.64 - mouth_extra),
                x0 + bw * (0.76 + mouth_extra),
                y0 + bh * (0.88 + mouth_extra),
            ],
            fill=255,
        )

    blur = max(4.0, max(w, h) * 0.012)
    return region.filter(ImageFilter.GaussianBlur(radius=blur))


def load_font(choice, size, text):
    # switch automatically to devanagari font when hindi text is used
    key = "hindi" if has_hindi(text) else choice
    path = FONT_FILES.get(key, FONT_FILES["clean"])
    if not path.exists():
        path = FONT_FILES["clean"]

    layout = ImageFont.Layout.RAQM if has_hindi(text) else ImageFont.Layout.BASIC
    try:
        font = ImageFont.truetype(str(path), size=size, layout_engine=layout)
    except OSError:
        font = ImageFont.truetype(str(path), size=size)

    try:
        if b"Bold" in font.get_variation_names():
            font.set_variation_by_name(b"Bold")
    except (OSError, AttributeError):
        pass

    return font


def draw_text_sheet(size, text, font_choice, font_size, density="normal"):
    width, height = size
    preset = DENSITY_PRESETS.get(density, DENSITY_PRESETS["normal"])
    sheet = Image.new("L", size, 0)
    draw = ImageDraw.Draw(sheet)
    font = load_font(font_choice, font_size, text)

    phrase = f"{text}{preset['gap']}"
    bbox = draw.textbbox((0, 0), phrase, font=font)
    phrase_w = max(1, bbox[2] - bbox[0])
    line_h = max(1, round(font_size * preset["line_mult"]))

    # repeat words enough times to fill each row and handle horizontal stagger
    repeats = (width // phrase_w) + 3
    line = phrase * repeats
    shift = max(font_size, round(phrase_w * 0.37))

    y = -round(font_size * 0.15)
    row = 0
    while y < height + line_h:
        offset = (row * shift) % phrase_w
        draw.text((-offset, y), line, fill=255, font=font)
        y += line_h
        row += 1

    return sheet


def text_mask(
    size,
    text,
    font_choice,
    font_size,
    detail_mask=None,
    density="normal",
    detail_level="standard",
    coarse_sheet=None,
):
    coarse = coarse_sheet if coarse_sheet is not None else draw_text_sheet(
        size, text, font_choice, font_size, density=density
    )
    if detail_mask is None or detail_level == "off":
        return coarse

    cfg = DETAIL_LEVELS.get(detail_level, DETAIL_LEVELS["standard"])
    fine_size = max(7, round(font_size * cfg["scale"]))
    fine = draw_text_sheet(size, text, font_choice, fine_size, density=density)
    return Image.composite(fine, coarse, detail_mask)


def apply_style(img, style, custom_color, background):
    if style == "bw":
        return img.convert("L").convert("RGB")

    if style == "custom":
        gray = np.asarray(img.convert("L"), dtype=np.float32) / 255.0
        # light custom text on dark bg follows brightness; dark ink on light bg follows shadow
        if brightness(custom_color) > brightness(background):
            weight = np.clip(gray * 1.05, 0.0, 1.0)
        else:
            weight = np.clip((1.0 - gray) * 1.05, 0.0, 1.0)

        bg = np.array(background, dtype=np.float32)
        fg = np.array(custom_color, dtype=np.float32)
        out = bg[None, None, :] * (1.0 - weight[:, :, None]) + fg[None, None, :] * weight[:, :, None]
        return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), mode="RGB")

    return img


def render(
    image_bytes,
    text,
    *,
    font_choice="clean",
    letter_size=24,
    density="normal",
    style="photo",
    custom_color="#ffffff",
    background="#000000",
    remove_bg=True,
    finer_letters=True,
    detail_level=None,
    output_size="screen",
):
    clean_text = " ".join((text or "").split())[:200]
    if not clean_text:
        raise ValueError("Please enter some text for the portrait.")

    if detail_level is None:
        detail_level = "standard" if finer_letters else "off"
    if detail_level not in DETAIL_LEVELS:
        detail_level = "standard"

    with Image.open(io.BytesIO(image_bytes)) as opened:
        img = ImageOps.exif_transpose(opened).convert("RGB")

    target_max = SIZE_LIMITS.get(output_size, SIZE_LIMITS["screen"])
    w, h = img.size
    scale = target_max / max(w, h)
    new_size = (max(1, round(w * scale)), max(1, round(h * scale)))
    if new_size != img.size:
        img = img.resize(new_size, Image.Resampling.LANCZOS)

    # scale slider value (built for 2000 px screen size) up for A4/A3/A2 posters
    scaled_px = max(10, round(letter_size * (max(img.size) / 2000.0)))

    detail = detail_region(img, detail_level=detail_level) if detail_level != "off" else None
    mask = text_mask(
        img.size,
        clean_text,
        font_choice,
        scaled_px,
        detail,
        density=density,
        detail_level=detail_level,
    )

    if remove_bg:
        alpha = person_alpha(img)
        mask = ImageChops.multiply(mask, alpha)

    bg_rgb = parse_color(background, (0, 0, 0))
    custom_rgb = parse_color(custom_color, (255, 255, 255))
    photo = apply_style(img, style, custom_rgb, bg_rgb)

    result = Image.new("RGB", img.size, bg_rgb)
    result.paste(photo, mask=mask)
    return result
