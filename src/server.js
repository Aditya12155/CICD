import "dotenv/config";
import express from "express";
import rateLimit from "express-rate-limit";
import { v4 as uuid } from "uuid";
import { fileURLToPath } from "url";
import path from "path";
import { jobs, isValidRepoUrl, startPreview, teardown } from "./pipeline.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "public")));

const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT_PREVIEWS) || 5;

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10, // 10 preview requests per 15 min per IP
  standardHeaders: true,
  legacyHeaders: false,
});

app.post("/preview", limiter, async (req, res) => {
  const { repoUrl, branch, subDir } = req.body || {};

  if (!isValidRepoUrl(repoUrl)) {
    return res.status(400).json({ error: "Provide a valid https GitHub/GitLab/Bitbucket repo URL" });
  }

  const cleanSubDir = typeof subDir === "string" ? subDir.trim().replace(/^\/+|\/+$/g, "") : "";
  if (cleanSubDir.includes("..")) {
    return res.status(400).json({ error: "Invalid subfolder path" });
  }

  const activeCount = [...jobs.values()].filter((j) => j.status !== "failed").length;
  if (activeCount >= MAX_CONCURRENT) {
    return res.status(503).json({ error: "Too many active previews right now, try again shortly" });
  }

  const jobId = uuid();
  jobs.set(jobId, { status: "queued" });
  res.status(202).json({ jobId, statusUrl: `/preview/${jobId}` });

  startPreview(jobId, repoUrl.trim(), branch || "main", cleanSubDir);
});

app.get("/preview/:jobId", (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: "not found (expired or invalid job id)" });

  const { timer, repoDir, ...safeJob } = job; // don't leak internal fields
  res.json(safeJob);
});

app.delete("/preview/:jobId", async (req, res) => {
  if (!jobs.has(req.params.jobId)) return res.status(404).json({ error: "not found" });
  await teardown(req.params.jobId);
  res.status(204).end();
});

app.get("/health", (_req, res) => res.json({ ok: true, activePreviews: jobs.size }));

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`repo-preview-pipeline listening on http://localhost:${PORT}`);
});