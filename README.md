# Text Portrait

Redraw any portrait photo or video using words you choose as a stencil.

This repository contains:

1. **Python / Flask app** (root folder: `app.py`, `render.py`, `video_render.py`, `templates/index.html`, `fonts/`).
2. **Static Netlify / Vite website** (`web/` folder) that runs 100% in the browser using the Canvas API, `@mediapipe/tasks-vision`, and WebCodecs / MediaRecorder.

---

## Option A: Static Website (Netlify Deployment — `web/`)

All image and video processing runs locally in the user's browser; files are never uploaded to a server.

### Local development

```bash
cd web
npm install
npm run dev
```

### Build for production

```bash
cd web
npm run build
```

### Deploy to Netlify

`netlify.toml` is already configured at the repository root:

- **Base directory:** `web`
- **Build command:** `npm run build`
- **Publish directory:** `dist`

Steps:
1. Push this repository to GitHub / GitLab / Bitbucket.
2. In Netlify, choose **Add new site -> Import an existing project** and select the repo.
3. Netlify reads `netlify.toml` automatically (`base = "web"`, `command = "npm run build"`, `publish = "dist"`).
4. Click **Deploy site**.

Or deploy via Netlify CLI from the repo root:

```bash
npx netlify-cli deploy --build --prod
```

---

## Option B: Python / Flask App (Root Folder)

### Setup and running

```bash
python -m venv venv
# Linux / macOS:
source venv/bin/activate
# Windows:
venv\Scripts\activate

pip install -r requirements.txt
python app.py
```

Open `http://127.0.0.1:5000` in your browser.

### Notes for Python app

- **OpenCV `< 5`:** `requirements.txt` pins `opencv-python<5.0` inside the virtual environment for Haar cascade compatibility.
- **Video Portrait & Audio (FFmpeg):** Video rendering works out of the box with OpenCV, and automatically uses `ffmpeg` (if installed on `PATH`) for H.264 MP4 output and keeping original audio.
- **Hindi text (FriBiDi / Libraqm):** Pillow requires `libraqm` and `FriBiDi` on your system for complex Devanagari script shaping in Python (`NotoSansDevanagari.ttf`).
  - Ubuntu / Debian: `sudo apt-get install libfribidi-dev libharfbuzz-dev libraqm-dev`
  - macOS: `brew install fribidi harfbuzz libraqm`
  - Windows: install prebuilt `fribidi` / `libraqm` DLLs onto `PATH` if Devanagari text rendering raises a layout error.
