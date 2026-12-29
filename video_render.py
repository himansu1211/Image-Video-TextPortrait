import shutil
import subprocess
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageChops

import render

MAX_VIDEO_BYTES = 100 * 1024 * 1024
ALLOWED_VIDEO_EXTS = (".mp4", ".webm", ".mov")

VIDEO_SIZES = {
    "480p": 854,
    "720p": 1280,
    "1080p": 1920,
}


def find_ffmpeg():
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


def probe_video(video_path):
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise ValueError("Could not open that file as an MP4, WebM, or MOV video.")

    try:
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)

        if width <= 0 or height <= 0:
            ok, frame = cap.read()
            if not ok or frame is None:
                raise ValueError("The uploaded video has no readable video frames.")
            height, width = frame.shape[:2]

        if fps <= 0 or fps > 120:
            fps = 24.0

        duration = frame_count / fps if frame_count > 0 else 0.0
        return {
            "width": width,
            "height": height,
            "fps": fps,
            "frame_count": frame_count,
            "duration": duration,
        }
    finally:
        cap.release()


def even_dimensions(orig_w, orig_h, max_side):
    scale = max_side / max(orig_w, orig_h)
    w = max(2, round(orig_w * scale / 2) * 2)
    h = max(2, round(orig_h * scale / 2) * 2)
    return w, h


def blend_masks(prev_mask, curr_mask, curr_weight):
    if curr_mask is None:
        return prev_mask
    if prev_mask is None or prev_mask.size != curr_mask.size:
        return curr_mask
    prev_arr = np.asarray(prev_mask, dtype=np.float32)
    curr_arr = np.asarray(curr_mask, dtype=np.float32)
    mixed = prev_arr * (1.0 - curr_weight) + curr_arr * curr_weight
    return Image.fromarray(np.clip(mixed, 0, 255).astype(np.uint8), mode="L")


def render_video(
    input_path,
    output_path,
    text,
    *,
    font_choice="clean",
    letter_size=24,
    density="normal",
    style="photo",
    custom_color="#ffffff",
    background="#000000",
    remove_bg=True,
    detail_level="standard",
    video_size="720p",
    target_fps=15,
    max_duration=5.0,
    keep_audio=True,
    on_progress=None,
    cancel_event=None,
):
    clean_text = " ".join((text or "").split())[:200]
    if not clean_text:
        raise ValueError("Please enter some text for the video portrait.")

    info = probe_video(input_path)
    src_fps = info["fps"]
    target_fps = max(5, min(30, int(target_fps)))

    src_duration = info["duration"] if info["duration"] > 0 else max_duration
    render_duration = max(0.2, min(float(max_duration), src_duration, 30.0))
    total_out_frames = max(1, round(render_duration * target_fps))

    max_side = VIDEO_SIZES.get(video_size, VIDEO_SIZES["720p"])
    out_w, out_h = even_dimensions(info["width"], info["height"], max_side)

    # scale font size relative to 2000 px image base while keeping video text legible
    scaled_px = max(9, round(letter_size * (max(out_w, out_h) / 2000.0)))
    bg_rgb = render.parse_color(background, (0, 0, 0))
    custom_rgb = render.parse_color(custom_color, (255, 255, 255))

    # cache the base text grid once so words stay locked in place across frames
    coarse_sheet = render.draw_text_sheet(
        (out_w, out_h), clean_text, font_choice, scaled_px, density=density
    )

    ffmpeg_exe = find_ffmpeg()
    ff_proc = None
    writer = None
    has_audio = False
    codec_name = "mp4v"

    if ffmpeg_exe:
        cmd = [
            ffmpeg_exe,
            "-y",
            "-f",
            "rawvideo",
            "-vcodec",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-s",
            f"{out_w}x{out_h}",
            "-r",
            str(target_fps),
            "-i",
            "-",
        ]
        if keep_audio:
            cmd += ["-t", f"{render_duration:.3f}", "-i", str(input_path), "-map", "0:v:0", "-map", "1:a?"]
        cmd += ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"]
        if keep_audio:
            cmd += ["-c:a", "aac", "-shortest"]
        cmd.append(str(output_path))
        ff_proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        codec_name = "h264"
        has_audio = keep_audio
    else:
        writer = cv2.VideoWriter(
            str(output_path),
            cv2.VideoWriter_fourcc(*"mp4v"),
            float(target_fps),
            (out_w, out_h),
        )
        if not writer.isOpened():
            raise RuntimeError("Could not initialize OpenCV MP4 VideoWriter on this system.")

    cap = cv2.VideoCapture(str(input_path))
    prev_detail = None
    prev_alpha = None
    last_rgb = None
    src_pos = -1

    try:
        for out_idx in range(total_out_frames):
            if cancel_event and cancel_event.is_set():
                raise InterruptedError("Video rendering cancelled.")

            wanted_src_idx = round(out_idx * src_fps / target_fps)
            while src_pos < wanted_src_idx:
                ok, frame_bgr = cap.read()
                src_pos += 1
                if ok and frame_bgr is not None:
                    last_rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)
                else:
                    break

            if last_rgb is None:
                break

            resized = cv2.resize(last_rgb, (out_w, out_h), interpolation=cv2.INTER_AREA)
            frame_img = Image.fromarray(resized, mode="RGB")

            if detail_level != "off":
                curr_detail = render.detail_region(frame_img, detail_level=detail_level)
                detail_mask = blend_masks(prev_detail, curr_detail, 0.55)
                if detail_mask is not None:
                    prev_detail = detail_mask
            else:
                detail_mask = None

            mask = render.text_mask(
                (out_w, out_h),
                clean_text,
                font_choice,
                scaled_px,
                detail_mask,
                density=density,
                detail_level=detail_level,
                coarse_sheet=coarse_sheet,
            )

            if remove_bg:
                curr_alpha = render.person_alpha(frame_img)
                alpha = blend_masks(prev_alpha, curr_alpha, 0.65)
                prev_alpha = alpha
                mask = ImageChops.multiply(mask, alpha)

            styled = render.apply_style(frame_img, style, custom_rgb, bg_rgb)
            out_img = Image.new("RGB", (out_w, out_h), bg_rgb)
            out_img.paste(styled, mask=mask)
            out_arr = np.asarray(out_img, dtype=np.uint8)

            if ff_proc:
                ff_proc.stdin.write(out_arr.tobytes())
            else:
                writer.write(cv2.cvtColor(out_arr, cv2.COLOR_RGB2BGR))

            if on_progress:
                on_progress(out_idx + 1, total_out_frames)

        if ff_proc:
            ff_proc.stdin.close()
            stderr_bytes = ff_proc.stderr.read()
            ret = ff_proc.wait()
            if ret != 0:
                err_msg = stderr_bytes.decode("utf-8", "ignore").strip().splitlines()[-1:] or ["ffmpeg failed"]
                raise RuntimeError(f"FFmpeg video encoding failed: {err_msg[0]}")
        elif writer:
            writer.release()

        return {
            "width": out_w,
            "height": out_h,
            "fps": target_fps,
            "frames": total_out_frames,
            "codec": codec_name,
            "has_audio": has_audio,
            "used_ffmpeg": bool(ffmpeg_exe),
        }
    except Exception:
        if ff_proc:
            try:
                if ff_proc.stdin:
                    ff_proc.stdin.close()
            except Exception:
                pass
            ff_proc.terminate()
            ff_proc.wait()
        elif writer:
            writer.release()
        raise
    finally:
        cap.release()
