import io
import shutil
import tempfile
import threading
import uuid
from pathlib import Path

from flask import Flask, after_this_request, jsonify, render_template, request, send_file
from PIL import UnidentifiedImageError
from werkzeug.exceptions import RequestEntityTooLarge

from render import DETAIL_LEVELS, DENSITY_PRESETS, SIZE_LIMITS, render
from video_render import ALLOWED_VIDEO_EXTS, MAX_VIDEO_BYTES, VIDEO_SIZES, probe_video, render_video

MAX_PHOTO_BYTES = 10 * 1024 * 1024
MAX_TEXT_LENGTH = 200

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = MAX_VIDEO_BYTES

video_jobs = {}
jobs_lock = threading.Lock()


@app.errorhandler(RequestEntityTooLarge)
def handle_large_upload(_err):
    return jsonify({"error": "Uploaded file exceeds the size limit (10 MB photo / 100 MB video)."}), 413


@app.get("/")
def index():
    return render_template("index.html")


def parse_shared_options(form):
    text = (form.get("text") or "").strip()[:MAX_TEXT_LENGTH]
    font = form.get("font", "clean")
    if font not in ("clean", "classic", "handwriting"):
        font = "clean"

    try:
        letter_size = int(form.get("letter_size", 24))
    except ValueError:
        letter_size = 24
    letter_size = max(12, min(64, letter_size))

    density = form.get("density", "normal")
    if density not in DENSITY_PRESETS:
        density = "normal"

    style = form.get("style", "photo")
    if style not in ("photo", "bw", "custom"):
        style = "photo"

    custom_color = form.get("custom_color", "#ffffff")
    background = form.get("background", "#000000")
    remove_bg = form.get("remove_bg", "on") in ("on", "true", "1", "yes")

    detail_level = form.get("detail_level")
    if detail_level not in DETAIL_LEVELS:
        finer = form.get("finer_letters", "on") in ("on", "true", "1", "yes")
        detail_level = "standard" if finer else "off"

    return {
        "text": text,
        "font": font,
        "letter_size": letter_size,
        "density": density,
        "style": style,
        "custom_color": custom_color,
        "background": background,
        "remove_bg": remove_bg,
        "detail_level": detail_level,
    }


@app.post("/render")
def render_portrait():
    photo = request.files.get("photo")
    if not photo or not photo.filename:
        return jsonify({"error": "Please upload a JPG or PNG photo."}), 400

    if photo.filename.lower().endswith((".heic", ".heif")):
        return jsonify({"error": "HEIC photos are not supported. Please convert the photo to JPG or PNG."}), 400

    image_bytes = photo.read()
    if not image_bytes:
        return jsonify({"error": "The uploaded photo file is empty."}), 400
    if len(image_bytes) > MAX_PHOTO_BYTES:
        return jsonify({"error": "Photo is larger than the 10 MB limit."}), 413

    opts = parse_shared_options(request.form)
    if not opts["text"]:
        return jsonify({"error": "Please type some text (up to 200 characters)."}), 400

    size = request.form.get("size", "screen")
    if size not in SIZE_LIMITS:
        size = "screen"

    try:
        portrait = render(
            image_bytes,
            opts["text"],
            font_choice=opts["font"],
            letter_size=opts["letter_size"],
            density=opts["density"],
            style=opts["style"],
            custom_color=opts["custom_color"],
            background=opts["background"],
            remove_bg=opts["remove_bg"],
            detail_level=opts["detail_level"],
            output_size=size,
        )
    except UnidentifiedImageError:
        return jsonify({"error": "Could not read that file as a JPG or PNG image."}), 400
    except Exception as exc:
        return jsonify({"error": f"Could not generate portrait: {exc}"}), 400

    buf = io.BytesIO()
    portrait.save(buf, format="PNG")
    buf.seek(0)
    return send_file(buf, mimetype="image/png", download_name="text-portrait.png")


def run_video_job(job_id, tmp_dir, input_path, output_path, opts, video_opts):
    def on_progress(frame, total):
        with jobs_lock:
            job = video_jobs.get(job_id)
            if job:
                job["frame"] = frame
                job["total_frames"] = total
                job["message"] = f"Rendering frame {frame} of {total}..."

    with jobs_lock:
        job = video_jobs[job_id]
        cancel_event = job["cancel_event"]

    try:
        meta = render_video(
            input_path,
            output_path,
            opts["text"],
            font_choice=opts["font"],
            letter_size=opts["letter_size"],
            density=opts["density"],
            style=opts["style"],
            custom_color=opts["custom_color"],
            background=opts["background"],
            remove_bg=opts["remove_bg"],
            detail_level=opts["detail_level"],
            video_size=video_opts["video_size"],
            target_fps=video_opts["fps"],
            max_duration=video_opts["duration"],
            keep_audio=video_opts["keep_audio"],
            on_progress=on_progress,
            cancel_event=cancel_event,
        )
        with jobs_lock:
            job["status"] = "done"
            job["meta"] = meta
            job["message"] = f"Video ready ({meta['width']}x{meta['height']}, {meta['fps']} fps)."
    except InterruptedError:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        with jobs_lock:
            job["status"] = "cancelled"
            job["message"] = "Video rendering cancelled."
    except Exception as exc:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        with jobs_lock:
            job["status"] = "error"
            job["error"] = str(exc)


@app.post("/render-video")
def start_video_render():
    video = request.files.get("video")
    if not video or not video.filename:
        return jsonify({"error": "Please upload an MP4, WebM, or MOV video."}), 400

    ext = Path(video.filename).suffix.lower()
    if ext not in ALLOWED_VIDEO_EXTS:
        return jsonify({"error": "Unsupported video format. Please upload an MP4, WebM, or MOV file."}), 400

    opts = parse_shared_options(request.form)
    if not opts["text"]:
        return jsonify({"error": "Please type some text (up to 200 characters)."}), 400

    video_size = request.form.get("video_size", "720p")
    if video_size not in VIDEO_SIZES:
        video_size = "720p"

    try:
        fps = max(5, min(30, int(request.form.get("fps", 15))))
    except ValueError:
        fps = 15

    try:
        duration = max(1.0, min(30.0, float(request.form.get("duration", 5))))
    except ValueError:
        duration = 5.0

    keep_audio = request.form.get("keep_audio", "on") in ("on", "true", "1", "yes")

    tmp_dir = tempfile.mkdtemp(prefix="textportrait_vid_")
    input_path = Path(tmp_dir) / f"input{ext}"
    output_path = Path(tmp_dir) / "output.mp4"

    try:
        video.save(input_path)
        size_bytes = input_path.stat().st_size
        if size_bytes == 0:
            raise ValueError("The uploaded video file is empty.")
        if size_bytes > MAX_VIDEO_BYTES:
            raise ValueError("Video is larger than the 100 MB limit.")
        probe_video(input_path)
    except Exception as exc:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        return jsonify({"error": str(exc)}), 400

    job_id = uuid.uuid4().hex
    cancel_event = threading.Event()
    with jobs_lock:
        video_jobs[job_id] = {
            "status": "running",
            "frame": 0,
            "total_frames": 0,
            "message": "Starting video render...",
            "error": None,
            "meta": None,
            "tmp_dir": tmp_dir,
            "output_path": str(output_path),
            "cancel_event": cancel_event,
        }

    video_opts = {
        "video_size": video_size,
        "fps": fps,
        "duration": duration,
        "keep_audio": keep_audio,
    }
    thread = threading.Thread(
        target=run_video_job,
        args=(job_id, tmp_dir, input_path, output_path, opts, video_opts),
        daemon=True,
    )
    thread.start()
    return jsonify({"job_id": job_id}), 202


@app.get("/video-status/<job_id>")
def video_status(job_id):
    with jobs_lock:
        job = video_jobs.get(job_id)
        if not job:
            return jsonify({"error": "Video job not found."}), 404
        return jsonify(
            {
                "status": job["status"],
                "frame": job["frame"],
                "total_frames": job["total_frames"],
                "message": job["message"],
                "error": job["error"],
                "meta": job["meta"],
            }
        )


@app.post("/video-cancel/<job_id>")
def cancel_video(job_id):
    with jobs_lock:
        job = video_jobs.get(job_id)
        if not job:
            return jsonify({"error": "Video job not found."}), 404
        job["cancel_event"].set()
    return jsonify({"status": "cancelling"})


@app.get("/video-result/<job_id>")
def download_video_result(job_id):
    with jobs_lock:
        job = video_jobs.get(job_id)
        if not job or job["status"] != "done":
            return jsonify({"error": "Rendered video is not ready."}), 404
        output_path = Path(job["output_path"])
        tmp_dir = job["tmp_dir"]

    if not output_path.exists():
        return jsonify({"error": "Rendered video file is no longer available."}), 404

    data = output_path.read_bytes()

    @after_this_request
    def cleanup(response):
        shutil.rmtree(tmp_dir, ignore_errors=True)
        with jobs_lock:
            video_jobs.pop(job_id, None)
        return response

    return send_file(
        io.BytesIO(data),
        mimetype="video/mp4",
        as_attachment=False,
        download_name="text-portrait.mp4",
    )


if __name__ == "__main__":
    app.run(debug=True)
