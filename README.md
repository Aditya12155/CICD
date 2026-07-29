# repo-preview-pipeline

Clone a public git repo, build it in Docker, and expose it temporarily via ngrok — a
self-hosted "PR preview" style service.

## How it works

1. `POST /preview` with a repo URL → clones it, detects the stack (or uses the repo's
   own `Dockerfile` if present), builds an image, runs it sandboxed, opens an ngrok
   tunnel, and returns a job ID immediately.
2. `GET /preview/:jobId` → poll for status (`queued` → `cloning` → `building` →
   `starting` → `ready`) and the public URL once ready.
3. After `PREVIEW_TTL_MINUTES` (default 30), the container, image, tunnel, and cloned
   files are automatically torn down. You can also `DELETE /preview/:jobId` to tear
   down early.

## Setup

```bash
npm install
cp .env.example .env
# edit .env and add your ngrok authtoken from https://dashboard.ngrok.com/get-started/your-authtoken
npm start
```

Requires Docker installed and running locally (the app shells out to the `docker` CLI).

## Usage

```bash
curl -X POST http://localhost:4000/preview \
  -H "Content-Type: application/json" \
  -d '{"repoUrl": "https://github.com/someuser/some-static-site"}'
# -> { "jobId": "...", "statusUrl": "/preview/..." }

curl http://localhost:4000/preview/<jobId>
# -> { "status": "ready", "url": "https://xxxx.ngrok-free.app", "expiresAt": ... }
```

## Stack detection

If the repo has its own `Dockerfile`, that's always used as-is. Otherwise it falls back
to a template based on what's in the repo root:

| Detected file            | Template used             | Default port |
|---------------------------|---------------------------|---------------|
| `package.json`            | `templates/node.Dockerfile`   | 3000 |
| `requirements.txt` / `manage.py` | `templates/python.Dockerfile` | 8000 |
| `index.html`              | `templates/static.Dockerfile` | 3000 |

## Security notes — read before exposing this publicly

This runs **untrusted code from the internet**. The defaults here are a starting point,
not a complete solution:

- Containers run with `--memory`, `--cpus`, `--pids-limit`, `--cap-drop=ALL`,
  `--security-opt=no-new-privileges`, and an internal-only Docker network.
- Build and clone steps are time-boxed so a malicious or huge repo can't hang the queue.
- A per-IP rate limit caps how many previews someone can request.
- A hard cap (`MAX_CONCURRENT_PREVIEWS`) limits total simultaneous previews.
- ngrok URLs are public to anyone with the link — don't assume privacy.
- For anything beyond personal/internal use, consider running builds inside a stronger
  isolation boundary (gVisor, Kata Containers, or a throwaway VM per build) since
  container escapes are a real risk when running arbitrary strangers' code.

## Extending

- Swap the in-memory `jobs` Map for Redis + BullMQ if you need durability across
  restarts or many concurrent builds.
- Add a webhook (GitHub `push` events) to auto-trigger a preview per PR instead of a
  manual `POST /preview` call.
- Add a `GET /` dashboard listing active previews and their expiry countdowns.
