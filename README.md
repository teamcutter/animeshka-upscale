# Animeshka Upscale

AI photo/video upscaler for vintage anime (pre-1980s–90s) — dual Real-ESRGAN inference pipeline with objective + perceptual quality analytics and Grafana dashboard.

> Sprint 1 — Research Memo (GOST) `Research_Memo_Sprint1_GOST.docx` — no custom training; two pretrained Real-ESRGAN (RRDB) models wrapped in a unified inference + analytics stack.

## Overview

Degradation of old anime (film grain, low resolution, analog compression artifacts) is naturally occurring — ideal blind super-resolution case for Real-ESRGAN. The project handles this by:

* **2K mode** — lightweight RRDB generator (reduced RRDB blocks/params) for preview/realtime
* **4K mode** — full RRDB generator (`nf=64, nb=23, gc=32`) for quality mode
* **Unified inference pipeline** — `image|video → model selector (2K/4K) → enhanced output`
* **Analytics module** — PSNR / SSIM / VMAF (where available) + linear regression → predicted subjective score QoP/MOS 1–5 (per Klink et al., r=0.99)
* **Dashboard** — Grafana panels: before/after pairs, objective metrics, QoP, quality-vs-degradation curve, 2K vs 4K speed/compute

Test run (Sprint 1): same 10 anime images + 1 video through both models; metrics + Grafana screenshots.

## Architecture

```
              ┌─────────────────────────────────┐
Client ─────▶ │ FastAPI REST API                │ ───▶ PostgreSQL (jobs, files, metrics)
              │  /api/upscale  /api/metrics      │
              └──────────┬──────────────────────┘
                         │
              ┌──────────▼──────────┐    ┌──────────────────┐
              │ Inference Pipeline  │───▶│ Analytics Module │
              │  RealESRGANUpscaler │    │ PSNR/SSIM/VMAF   │
              │  2K ○──── 4K ●     │    │ LR → QoP/MOS     │
              └──────────┬──────────┘    └────────┬─────────┘
                         │                       │
                    enhanced media   Prometheus ◀─ API + worker ──▶ Grafana ──▶ Frontend
                                     (scrape)                        (dashboard embed)
```

* **No training from scratch** — pretrained weights reused as-is; second-order degradation robustness (blur → resize → noise → JPEG ×2 + sinc ringing) from Real-ESRGAN (Wang et al., 2021) is leveraged.
* **Efficient 2K path** mirrors Tovar et al. (2023) residual CNN idea: compact model for CPU/realtime, ~same architecture, fewer blocks.

## Real-ESRGAN Inference

### Model

* **RRDBNet**: `in_nc=3, out_nc=3, nf=64, nb=23, gc=32`, `scale=2`, `PixelUnshuffle(2)` → `conv_first` → 23× `RRDB` → `conv_body` → 2× `nearest×2 + conv` → `conv_hr` → `conv_last`, `LeakyReLU(0.2)`
* **RRDB**: 3× `ResidualDenseBlock` + residual scale `0.2`
* **ResidualDenseBlock**: 5 convs with dense concatenation (`nf→gc`, `nf+gc→gc`, … `nf+4gc→nf`), `LeakyReLU(0.2)`, residual `×0.2 + x`
* **Weight**: `weights/upscale_model/RealESRGAN_x2plus.pth` — handles `params_ema` / `params` keys, `weights_only=True`

### Runtime (`RealESRGANUpscaler`)

```python
@dataclass
class UpscalerConfig:
    device: str       # cuda | cpu
    tile_size: int    # 512 default
    model_path: str   # dir containing RealESRGAN
    scale: int = 2
```

* `load_model()` — `cudnn.benchmark=False`, `allow_tf32=True`, `channels_last`, `half()` on CUDA, `eval()`
* `enhance(image: PIL.Image, max_size=1920) -> PIL.Image` — Lanczos downsize if `max(w,h) > max_size//scale`, RGB→BGR→`float32/255`→`torch`, replicate-pad to fixed canvas (`max_size//scale` rounded even) for single-shape CUDA compilation, OOM fallback to `_tile_process`, crop padding, BGR→RGB→PIL
* `_tile_process(img)` — tiled inference with `tile_pad=10`, even-pad for `pixel_unshuffle`, output stitching
* `warmup(max_size=1920)` — dummy canvas pass to pre-compile CUDA kernels behind health-check
* `unload()` — `del model + empty_cache()`
* Video = frame-wise `enhance()` + re-mux via `ffmpeg`

### Libraries

| Lib | Version | Use |
|-----|---------|-----|
| `torch` | 2.5.1 (CUDA 12.1) | RRDB inference |
| `torchvision` | 0.20.1 | |
| `opencv-python-headless` | 4.13.0.90 | color conversion, preproc |
| `pillow` | 12.0.0 | I/O, resize |
| `numpy` | 2.1.1 | tensor/array |
| `fastapi` 0.128 + `uvicorn` 0.40 | — | REST API |
| `pydantic-settings` 2.13 | — | `Settings` + YAML source |
| `pyyaml` 6.0 | — | `config.yml` |
| `prometheus-fastapi-instrumentator` 7.0 + `prometheus-client` | — | HTTP + business metrics |
| `httpx`, `python-multipart` | — | API |
| `sqlalchemy` 2.0 + `alembic` 1.14 | — | ORM + migrations |
| `psycopg` 3 | — | PostgreSQL driver |

> Package manager: **uv**. Dev: `pytest`, `ruff`, `ty`.

## Project Structure

```
animeshka-upscale/
├── backend/                        # Python: API, worker, inference, CLI (uv)
│   ├── src/
│   │   ├── app.py                  # FastAPI factory
│   │   ├── worker.py               # queue worker (python -m src.worker)
│   │   ├── cli.py                  # offline image/video upscale
│   │   ├── container.py            # DI
│   │   ├── core/config.py          # Settings (app/model/upscale/image/log)
│   │   ├── features/
│   │   │   ├── upscale/api/        # POST /upscale, GET /jobs/{id}
│   │   │   ├── auth/               # register/login/logout, session cookie
│   │   │   ├── feed/               # publish a job, public feed of all users
│   │   │   └── analytics/          # PSNR/SSIM/VMAF + LR QoP
│   │   ├── infrastructure/
│   │   │   ├── upscale/            # rrdb.py, residual_dense_block.py, upscaler.py
│   │   │   ├── analytics/metrics.py
│   │   │   ├── db/                 # SQLAlchemy engine, models, migrate
│   │   │   └── storage/            # SqlJobRepository, SqlUserRepository, SqlPostRepository, local files
│   │   └── shared/
│   │       └── metrics.py          # Prometheus business metrics (jobs, sizes, speed)
│   ├── tests/
│   ├── migrations/                 # Alembic (alembic.ini)
│   ├── weights/upscale_model/      # RealESRGAN_x2plus.pth (2K), RealESRGAN_x4plus.pth (4K)
│   ├── config.yml
│   ├── pyproject.toml
│   └── Dockerfile                  # python + uv + ffmpeg
├── frontend/                       # React + TypeScript + Vite + Tailwind (npm)
│   ├── src/
│   ├── public/
│   ├── nginx.conf                  # serves the SPA, proxies /api -> api:8000
│   ├── package.json
│   └── Dockerfile                  # node build -> nginx
├── deploy/grafana/                 # Grafana datasource + dashboard provisioning
├── deploy/prometheus/              # Prometheus scrape config (API + worker)
├── docker-compose.yml              # postgres, migrate, api, worker, frontend, prometheus, grafana
├── docker-compose.gpu.yml          # override: NVIDIA GPU for the worker
└── Research_Memo_Sprint1_GOST.docx
```

Each part has its own README: [backend](backend/README.md), [frontend](frontend/README.md).

## Requirements

* Docker + Docker Compose — enough to run everything
* For local development: Python 3.11–3.12 + [uv](https://docs.astral.sh/uv/) ≥0.4, Node.js 24 + npm
* `ffmpeg` with the `libx264` and AAC encoders for video processing (included in the backend image)
* PostgreSQL 15+ , Grafana 10+ (docker-compose provides)
* NVIDIA GPU with CUDA 12.1+ recommended; CPU fallback works (slow)

## Installation

```bash
git clone <repo> animeshka-upscale
cd animeshka-upscale

# backend (uv)
cd backend && uv sync --group dev && cd ..
# frontend (npm)
cd frontend && npm ci && cd ..
```

### Weights

```bash
mkdir -p backend/weights/upscale_model
curl -L -o backend/weights/upscale_model/RealESRGAN_x2plus.pth \
  https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth
# 4K variant (x4) — same API, scale=4
curl -L -o backend/weights/upscale_model/RealESRGAN_x4plus.pth \
  https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth

# or 2K lightweight — distilled / fewer nb (place as backend/weights/upscale_2k/)
```

### Docker

Full stack (PostgreSQL + migrations + API + worker + frontend + Grafana):

```bash
docker compose up --build     # UI :8080, API :8000, Grafana :3000 (admin/admin), Prometheus :9090, PostgreSQL :5432
docker compose up -d postgres # only the database, run backend/frontend locally
# worker on an NVIDIA GPU (nvidia-container-toolkit):
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up --build
```

A mode is available only if its weight file exists in `upscale.model_path`
(`RealESRGAN_x2plus.pth` for `2k`, `RealESRGAN_x4plus.pth` for `4k`). A missing file disables that
mode instead of failing startup: `/health` reports `"modes": {"2k": true, "4k": false}`, uploads
with a disabled mode get `422`, and the UI greys the option out.

```bash
curl http://localhost:8000/health
# {"status":"ok","database":"ok","backend":"realesrgan","worker":"embedded","modes":{"2k":true,"4k":false}}
```

#### macOS (Apple Silicon)

Start with automatic host detection:

```bash
bash scripts/run-stack.sh
```

On macOS, this starts a native MPS bridge on port 8766, then starts the regular container stack.
The API, database, queue worker and frontend stay in containers. The container worker sends image
and video frames to the bridge for GPU inference; if the bridge is unavailable, it uses the local
CPU fallback. Linux containers cannot access Metal directly, even when their host is a Mac.
On other operating systems the script starts the regular container stack without the bridge.
Set `CONTAINER_ENGINE=docker` or `CONTAINER_ENGINE=podman` to select an engine; otherwise Podman
is used if installed, then Docker.

Equivalent manual Mac startup:

```bash
bash scripts/start-mps-bridge.sh
podman compose up --build
```

The bridge requires `backend/.venv` and the Real-ESRGAN weights. It authenticates requests with
a token generated in `backend/data/mps-bridge.token`, shared through the existing data mount.
Its log and PID are in `backend/data/mps-bridge.log` and `backend/data/mps-bridge.pid`. It runs in
the background and stays available for subsequent ordinary Compose starts. The default worker
endpoint is `http://host.docker.internal:8766`; override `MPS_BRIDGE_URL` for another address.
The queue, file paths, result URLs and Prometheus scrape target remain inside the container stack.
Use `docker compose` instead of `podman compose` when running Docker Desktop.

For the CPU-only container setup:

Docker Desktop, OrbStack or Podman all work; the images are linux/arm64 and the worker runs the
model on CPU (no GPU passthrough on macOS, so leave `docker-compose.gpu.yml` out). CUDA wheels only
exist for x86_64; `backend/pyproject.toml` pins the CUDA index to that architecture and arm64 falls
back to the CPU wheels from PyPI.

```bash
# Podman: the VM needs more than the default memory for torch
podman machine set --memory 8192 && podman machine start
echo "UPSCALE__BACKEND=realesrgan" > backend/.env
podman compose up --build            # same compose file; uses docker-compose under the hood
```

`migrate` applies Alembic migrations once, then `api` (queues jobs) and `worker` (runs the model)
start; `frontend` is nginx serving the built SPA and proxying `/api` to `api`, so the UI at
http://localhost:8080 needs no CORS. `backend/data` and `backend/weights` are mounted into the
backend containers; `backend/.env` is picked up if present.

## Configuration

`backend/config.yml` + `backend/.env` (env overrides YAML, `__` nesting):

```yaml
# config.yml
upscale:
  backend: stub      # stub (Lanczos, no weights) | realesrgan
  model_path: ./weights/upscale_model
  tile_size: 512
  device: auto       # auto|cuda|mps|cpu
image:
  max_size_mb: 10
  max_width: 2048
  max_height: 2048
database:
  url: sqlite:///./data/animeshka.db   # postgresql://user:pass@host:5432/db
  auto_migrate: true                   # run Alembic on startup
worker:
  embedded: true     # true: API runs jobs itself; false: run `python -m src.worker`
  poll_interval: 1.0
metrics:
  enabled: true      # API serves /api/metrics; the worker binds worker_port for Prometheus
  worker_port: 9101
log:
  level: INFO
```

```bash
# .env (see .env.example)
UPSCALE__BACKEND=realesrgan
DATABASE__URL=postgresql://animeshka:animeshka@localhost:5432/animeshka
WORKER__EMBEDDED=false
```

## Usage

Backend commands (`uv run ...`) run from `backend/`, frontend commands (`npm ...`) from `frontend/`.

### Run API

```bash
cd backend
uv run uvicorn src.app:create_app --factory --reload --port 8000
# Swagger: http://localhost:8000/docs
```

Defaults need nothing else: SQLite in `backend/data/animeshka.db`, jobs run inside the API process.

### Run frontend

```bash
cd frontend
npm run dev    # http://localhost:5173, /api is proxied to the API on :8000
```

The UI talks to the API only through relative URLs (`frontend/src/api.ts`). The header badge reads
`/health` (active backend, available modes); the main tab does `POST /api/upscale` (or
`/api/upscale/video`) → polls `GET /api/jobs/{id}` until `done|failed` → shows the original (kept in
the browser) against `GET /api/jobs/{id}/result` in the before/after slider; the history tab lists
`GET /api/jobs` with result thumbnails and downloads.

### Run with PostgreSQL and a separate worker

```bash
docker compose up -d postgres
# .env: DATABASE__URL=postgresql://animeshka:animeshka@localhost:5432/animeshka
#       WORKER__EMBEDDED=false
uv run alembic upgrade head          # or rely on DATABASE__AUTO_MIGRATE=true
uv run uvicorn src.app:create_app --factory --port 8000   # terminal 1: API, only queues jobs
uv run python -m src.worker                               # terminal 2: worker, runs the model
```

Job lifecycle: `queued` → `processing` → `done | failed`. The worker claims jobs atomically
(`UPDATE ... WHERE status='queued'`, `FOR UPDATE SKIP LOCKED` on PostgreSQL), so several workers
can run in parallel.

### Database

Tables (`migrations/versions/`): `jobs` (status, mode, kind, timestamps), `files` (input/output
path, size, resolution), `metrics` (`job_id`, `name`, `value` — e.g. `processing_seconds`,
`output_megapixels`, `megapixels_per_second`, `input_size_bytes`; analytics adds PSNR/SSIM/QoP
here), `users` and `sessions` (accounts, migration `0002`), `posts` (jobs shared in the feed:
`job_id` unique, `published_at`, migration `0003`), `likes` (`post_id` + `user_id` primary key)
and `comments` (`post_id`, `user_id`, `text`, `created_at`; both migration `0005`). Deleting a job
or a user removes its posts, and unpublishing a post removes its likes and comments
(`ON DELETE CASCADE`). Grafana reads them through the provisioned PostgreSQL datasource.

```bash
uv run alembic upgrade head
uv run alembic revision --autogenerate -m "add column"   # after changing backend/src/infrastructure/db/models.py
uv run alembic downgrade -1
```

Video uploads (`MP4`, `MOV`, `WEBM`, `MKV`, `AVI`, up to 200 MB by default) use the same
queued/processing/done lifecycle as images, in both embedded and standalone worker modes.
The worker enhances one frame at a time with the selected model, then streams it to FFmpeg
as H.264/yuv420p MP4 with the first audio track encoded as AAC. Silent videos are supported.
Output uses the source's reported frame rate (variable frame timing is normalized to that rate),
and `max_size` limits the output's long side, defaulting to 1920 pixels, as it does for images.
Invalid or unreadable uploads are rejected before a job is queued; failed processing removes
partial output. FFmpeg must be installed on the worker for local development (`brew install ffmpeg`
on macOS or `sudo apt-get install ffmpeg` on Debian/Ubuntu); Docker already includes it.

Select **Тип: Видео** on the main tab, choose a file, and preview it before processing. Set start
and end times using the sliders or numeric inputs; the default is the first 10 seconds, with an
explicit **Всё видео** option for the full clip. Only the selected frames and matching audio are
upscaled. The API accepts `start_seconds` (default 0) and optional `end_seconds` (exclusive).
Intervals are rounded to frame boundaries and validated against the source duration; the selected
range is persisted with the job. The entire source file is uploaded even when only a segment is used.

For formats the browser cannot play directly, such as AVI, the UI requests a lightweight MP4
preview of up to 30 seconds from `POST /api/upscale/video/preview` (same upload size limit,
authenticated, no model inference or job creation). The API server also needs FFmpeg for this
fallback. Preview the original and enhanced versions after processing and download the MP4.
Finished videos can also be played and downloaded from history. Video job
metrics include `frame_count`, `fps`, `duration_seconds`, model processing time, file sizes and
throughput across all processed frames. PSNR, SSIM and sharpness metrics are averaged across
sampled frames (the first frame, then every 30 frames); `quality_sample_count` records how many
samples succeeded. As with image jobs, these measure the model output against the input, before
MP4 encoding. They measure fidelity and sharpness, rather than temporal consistency or VMAF.

### API

Everything under `/api` except `/api/auth/*` and `/api/metrics` needs a login, unless
`AUTH__REQUIRED=false` (`auth.required` in `config.yml`): then requests without a session run as a
shared built-in guest account (`guest@animeshka.local`, no usable password) and `/health` reports
`"auth": "open"`. Use that for local runs and metric collection while the UI has no login screen;
never in production. Logged-in users keep their own history either way. The session lives
in an HttpOnly cookie (`animeshka_session`, `SameSite=Lax`, 30 days by default), so the browser
sends it by itself, also for `<img src>`, `<video src>` and download links to
`/api/jobs/{id}/result`. Each user sees and downloads only their own jobs (someone else's job
answers 404). In Swagger (`/docs`) call `/api/auth/login` once and the other requests work.

```bash
# account: register logs in right away; -c/-b keep the session cookie in a file
curl -c jar -H "Content-Type: application/json" http://localhost:8000/api/auth/register \
  -d '{"email": "user@example.com", "password": "at-least-8", "name": "User"}'
curl -c jar -H "Content-Type: application/json" http://localhost:8000/api/auth/login \
  -d '{"email": "user@example.com", "password": "at-least-8"}'
curl -b jar http://localhost:8000/api/auth/me

# image 2K
curl -b jar -X POST http://localhost:8000/api/upscale \
  -F "file=@input.jpg" -F "mode=2k" | jq

# image 4K, output long side <= 2048
curl -b jar -X POST http://localhost:8000/api/upscale \
  -F "file=@input.jpg" -F "mode=4k" -F "max_size=2048"

# video
curl -b jar -X POST http://localhost:8000/api/upscale/video \
  -F "file=@clip.mp4" -F "mode=4k" -F "max_size=3840" \
  -F "start_seconds=120" -F "end_seconds=130"

# job status (+ input/output resolution and metrics)
curl -b jar http://localhost:8000/api/jobs/<id>

# my history, newest first
curl -b jar "http://localhost:8000/api/jobs?status=done&limit=20&offset=0"

# delete a job with its files
curl -b jar -X DELETE http://localhost:8000/api/jobs/<id>

# share any finished job (image or video, new or old) in the public feed / take it back
curl -b jar -X POST http://localhost:8000/api/jobs/<id>/publish
curl -b jar -X DELETE http://localhost:8000/api/jobs/<id>/publish

# the feed: everyone's published works, newest first; pass next_cursor for the next page
curl -b jar "http://localhost:8000/api/feed?limit=20"
curl -b jar "http://localhost:8000/api/feed?limit=20&cursor=<next_cursor>"

# search all published works before pagination; repeat tag= to require multiple hashtags
curl -b jar "http://localhost:8000/api/feed?q=sunset&tag=anime&tag=art&mode=4k&kind=image"

# extended word-prefix search; either word can match, both rank first, and -word excludes it
curl -b jar "http://localhost:8000/api/feed/search?q=anime%20sunset%20-blurry&kind=image"

# like / unlike a post, comment on it, read the thread (oldest first), delete a comment
curl -b jar -X PUT http://localhost:8000/api/feed/<post_id>/like
curl -b jar -X DELETE http://localhost:8000/api/feed/<post_id>/like
curl -b jar -H 'Content-Type: application/json' -d '{"text":"nice"}'   http://localhost:8000/api/feed/<post_id>/comments
curl -b jar "http://localhost:8000/api/feed/<post_id>/comments?limit=50"
curl -b jar -X DELETE http://localhost:8000/api/feed/<post_id>/comments/<comment_id>

curl -b jar -c jar -X POST http://localhost:8000/api/auth/logout
```

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/auth/register` | POST | Create an account (`email`, `password` 8+ chars, `name`) and log in; 201, 409 if the email is taken |
| `/api/auth/login` | POST | Log in (`email`, `password`), sets the session cookie; 401 on wrong credentials |
| `/api/auth/logout` | POST | End the session; 204 |
| `/api/auth/me` | GET | Current user (`id`, `email`, `name`, `created_at`); 401 if not logged in |
| `/api/upscale` | POST | Image upscale (`file`, `mode=2k|4k`, `max_size`) |
| `/api/upscale/video` | POST | Video upscale (`file`, `mode=2k\|4k`, `max_size`, `start_seconds`, `end_seconds`); H.264/AAC MP4 output |
| `/api/upscale/video/preview` | POST | Lightweight MP4 preview (`file`, `start_seconds`, `duration_seconds` up to 30); source duration in `X-Video-Duration` |
| `/api/jobs` | GET | My job history (`status`, `limit`, `offset`) |
| `/api/jobs/{id}` | GET | Job status + metrics |
| `/api/jobs/{id}` | DELETE | Delete the job and its files; 204 (409 while it is processing) |
| `/api/jobs/{id}/result` | GET | Download upscaled file (when `done`) |
| `/api/jobs/{id}/publish` | POST | Share any finished job of mine (image or video, also an old one from history); returns the job with `published: true` (409 if not `done`, idempotent) |
| `/api/jobs/{id}/publish` | DELETE | Take my job out of the feed with its likes and comments; the job and files stay |
| `/api/feed` | GET | Published works of all users, newest first: `{items, next_cursor}` (`limit` 1–50, `cursor`). Optional filters: repeated `tag` (all required), `q` (words in descriptions/author names, max 200 chars), `mode` (`2k`/`4k`), `kind` (`image`/`video`). Keep filters when passing the next cursor. |
| `/api/feed/search` | GET | Extended description and hashtag search: `q` matches any word prefix, ranks posts with more matches first, and supports `-word` exclusions. Optional `author` (exact name, case-insensitive), `mode`, `kind`, `limit`, and `cursor`. Returns `{items, next_cursor, query}`; keep the same filters for later pages. |
| `/api/feed/{post_id}` | GET | One feed item: author name, `mine`, `kind`, mode, input/output size, `media_url`, `original_url`, `description`, `tags`, `like_count`, `liked`, `comment_count` |
| `/api/feed/{post_id}/media` | GET | Upscaled image (PNG) or video (MP4) of a published post (shown inline, not as a download) |
| `/api/feed/{post_id}/original` | GET | Original upload of a published post (for a before/after view) |
| `/api/feed/{post_id}/like` | PUT / DELETE | Like / unlike the post (idempotent, anyone logged in, the author too); returns the feed item with new counts |
| `/api/feed/{post_id}/comments` | GET | Comments of the post, oldest first: `{items, next_cursor}`; each has author name, `mine`, `can_delete`, `text`, `created_at` |
| `/api/feed/{post_id}/comments` | POST | Comment on any post: `{"text": "..."}` (1–1000 chars after trimming) → 201 |
| `/api/feed/{post_id}/comments/{comment_id}` | DELETE | Delete a comment: its author or the post's owner (403 for others) → 204 |
| `/api/metrics` | GET | Prometheus metrics |
| `/health` | GET | Health check (503 if the database is down) + `modes` available on this server |
| `/docs` | GET | Swagger UI |


## Analytics & Dashboard

Every finished image job writes these rows into `metrics` (`job_id`, `name`, `value`), computed
on the luma channel by `backend/src/features/upscale/quality.py`:

| `name` | Meaning |
|--------|---------|
| `processing_seconds` | Model time only (no I/O, no metrics) |
| `input_megapixels`, `output_megapixels` | Size of what the model got / returned |
| `psnr_db`, `ssim` | Result shrunk back to the input size vs the input: faithfulness to the original (PSNR capped at 100) |
| `sharpness_bicubic`, `sharpness_output` | Variance of the Laplacian of a plain bicubic resize vs the model output: detail added over a resize |
| `sharpness_input` | Same measure on the input itself; known before processing, a feature of the QoP regression |

Analytics adds its own rows the same way (e.g. `qop`, `vmaf`); no schema change is needed. One
row per job for Grafana or pandas (works on PostgreSQL and SQLite):

```sql
SELECT j.id, j.user_id, j.mode, j.created_at,
       fi.width AS in_w, fi.height AS in_h, fo.width AS out_w, fo.height AS out_h,
       MAX(CASE WHEN m.name = 'processing_seconds' THEN m.value END) AS seconds,
       MAX(CASE WHEN m.name = 'psnr_db' THEN m.value END)            AS psnr_db,
       MAX(CASE WHEN m.name = 'ssim' THEN m.value END)               AS ssim,
       MAX(CASE WHEN m.name = 'sharpness_bicubic' THEN m.value END)  AS sharp_bicubic,
       MAX(CASE WHEN m.name = 'sharpness_output' THEN m.value END)   AS sharp_output
FROM jobs j
JOIN files fi ON fi.job_id = j.id AND fi.role = 'input'
JOIN files fo ON fo.job_id = j.id AND fo.role = 'output'
JOIN metrics m ON m.job_id = j.id
WHERE j.status = 'done'
GROUP BY j.id, j.user_id, j.mode, j.created_at, fi.width, fi.height, fo.width, fo.height;
```

**QoP regression (Sprint 6)**: `analytics/` — dataset runner, feature export
(`analytics/export_features.sql`), multiple linear regression of QoP vs Ridge / Lasso / naive
mean with R2, MAE, RMSE, VIF and k-fold CV. See [analytics/README.md](analytics/README.md).

The **Модели** tab (`http://localhost:8080/#models`) compares the regression models,
downloads their coefficients and predicts image quality before upscaling. The API reads
finished image jobs from its configured database, backfills missing quality metrics from
saved media, and automatically retrains when the dataset changes (at least 10 distinct
images). The tab shows dataset counts and update status. No manual CSV export is needed.
A labelled synthetic demo and an optional offline workflow for reports and manual labels
are also available; see the analytics README.

* **Objective**: PSNR, SSIM (scikit-image / pyiqa), VMAF (`libvmaf` if available) before/after
* **Subjective**: linear regression on 32 metric features → QoP/MOS 1–5 (sprint 1 model from Maksim)
* **Grafana**: PostgreSQL (per-job metrics) + Prometheus (time series); panels — before/after, metric tables, QoP gauge, degradation-vs-quality line, 2K vs 4K latency/throughput bar
* Test dataset (Banum): vintage anime stills — natural degradation, no synthetic blur

### Metrics & observability

Every finished job is measured in two places:

* **Prometheus** (time series, scraped via `deploy/prometheus/prometheus.yml`):
  * `upscale_jobs_total{kind,mode,status}` — jobs by media kind, 2K/4K mode and result
  * `upscale_jobs_in_progress{kind}` — jobs being processed right now
  * `upscale_job_duration_seconds{kind,mode}` — processing-time histogram (photos and videos)
  * `upscale_input_bytes{kind}` / `upscale_output_bytes{kind}` — file sizes
  * `upscale_input_megapixels{kind}` / `upscale_output_megapixels{kind}` — resolution size
  * `upscale_megapixels_per_second{kind,mode}` — throughput (speed)
  * `http_*` — request latency/rate from `prometheus-fastapi-instrumentator`
* **PostgreSQL** `metrics` table (`job_id`, `name`, `value`): the same numbers per job —
  `processing_seconds`, `input_megapixels`, `output_megapixels`, `megapixels_per_second`,
  `input_size_bytes`, `output_size_bytes`.

Endpoints: API `http://localhost:8000/api/metrics`, Prometheus `http://localhost:9090`,
Grafana `http://localhost:3000`. The worker serves `:9101/metrics` too, but in Docker Compose
that port is only visible inside the compose network (Prometheus scrapes `worker:9101`); open
`http://localhost:9090/targets` to check it. When the worker runs locally (`uv run python -m
src.worker`), it is `http://localhost:9101/metrics`. Provisioned dashboards
(`deploy/grafana/provisioning/dashboards/`, folder *Animeshka*):
**Animeshka — Pipeline metrics (Prometheus)**, **Animeshka — Jobs & media sizes (PostgreSQL)**
and **Animeshka — Quality & QoP (PostgreSQL)**.

Two kinds of throughput are shown, and they differ on purpose: Prometheus
`upscale_megapixels_per_second` divides by the whole job wall time (reading, saving, ffmpeg),
while `megapixels_per_second` in the `metrics` table divides by model inference time only.

## Team (Sprint 1, 01.09–14.09.2026)

| Member | Role | Ownership |
|--------|------|-----------|
| Banum | Data Engineer | dataset, metrics/LR QoP, Grafana assembly, docs |
| Gleb | Backend | FastAPI, PostgreSQL, backend↔inference wiring |
| Ruslan | Backend (inference) | unified 2K/4K `RealESRGANUpscaler`, Grafana local run, 10+1 test pass |
| Maksim | Frontend | before/after UI, dashboard embed, API integration |

## Git Workflow

Single-branch trunk: `main` is `master`. No `develop`. All work via short-lived feature branches + PR into `main`.

```
main (master) ──●──●──●──────────●──●──●──  (protected)
                 \        \      /        \
feature/foo ──────●──●──●──●────●          ●──●  → PR → main
fix/bar   ─────────────●──●──●──●
```

Rules:

* Branch from `main`, PR back to `main` — no long-lived branches.
* Naming: `feature/<short>`, `fix/<short>`, `docs/<short>`, `chore/<short>` (e.g. `feature/upscaler-tile-fallback`).
* PR requirements: backend `ruff check` + `ty check` + `pytest` and frontend `npm run lint` + `npm run build` green, 1 approval, squash-merge. Delete branch after merge.
* Commit style: Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`).
* Never push directly to `main`; keep `main` deployable.

```bash
git checkout main && git pull
git checkout -b feature/my-change
# ... work ...
(cd backend && uv run ruff check src tests migrations && uv run ty check src tests && uv run pytest -v)
(cd frontend && npm run lint && npm run build)
git push -u origin feature/my-change
# open PR: feature/my-change → main
```

## Development

```bash
# backend/
uv run ruff check src tests migrations
uv run ruff format src tests migrations
uv run ty check src tests
uv run pytest -v                                   # SQLite in a temp dir
TEST_DATABASE_URL=postgresql://animeshka:animeshka@localhost:5432/animeshka_test uv run pytest -v

# frontend/
npm run lint
npm run build
```

CI (`.github/workflows/ci.yml`) has two jobs: `backend` runs the suite twice (SQLite and a
PostgreSQL service), `frontend` lints and builds the app.

## References

1. Wang X. et al. Real-ESRGAN: Training Real-World Blind Super-Resolution with Pure Synthetic Data. arXiv:2107.10833, 2021.
2. Tovar N. et al. Image Upscaling with Deep Machine Learning for Energy-Efficient Data Communications. Electronics 12(3):689, 2023.
3. Klink J. et al. Video Quality Modelling — Classical vs ML. Applied Sciences 14(16):7029, 2024.
4. CyberLeninka — DL image enhancement survey (Banum source).

## License

MIT — see [LICENSE](LICENSE).
