import { execa } from "execa";
import fs from "fs-extra";
import path from "path";
import os from "os";
import {
  resolveDockerfile,
  buildImage,
  ensureNetwork,
  runContainer,
  stopAndRemoveContainer,
  removeImage,
  isContainerRunning,
  getContainerLogs,
  waitForPort,
} from "./docker.js";
import { openTunnel, closeTunnel } from "./ngrok.js";

const PREVIEWS_ROOT = process.env.PREVIEWS_ROOT || path.join(os.tmpdir(), "repo-previews");
const NETWORK_NAME = process.env.DOCKER_NETWORK || "preview-net";
const TTL_MS = (Number(process.env.PREVIEW_TTL_MINUTES) || 30) * 60 * 1000;

const REPO_URL_PATTERN =
  /^https:\/\/(github\.com|gitlab\.com|bitbucket\.org)\/[\w.-]+(\/[\w.-]+)+(\.git)?\/?$/;

export const jobs = new Map(); // jobId -> job record

export function isValidRepoUrl(url) {
  return typeof url === "string" && REPO_URL_PATTERN.test(url.trim());
}

export async function startPreview(jobId, repoUrl, branch = "main", subDir = "") {
  const repoDir = path.join(PREVIEWS_ROOT, jobId);
  const buildDir = subDir ? path.join(repoDir, subDir) : repoDir;
  updateJob(jobId, { status: "cloning" });

  try {
    // Guard against a leftover directory from a prior interrupted run
    // (e.g. a crash, or cleanup failing due to a file lock) blocking the clone.
    await fs.remove(repoDir);
    await fs.ensureDir(path.dirname(repoDir));

    // 1. Shallow clone, time-boxed so a huge/slow repo can't hang the queue.
    await execa(
      "git",
      ["clone", "--depth=1", "--branch", branch, "--single-branch", repoUrl, repoDir],
      { timeout: 60_000 }
    );

    if (subDir && !(await fs.pathExists(buildDir))) {
      throw new Error(`Subfolder "${subDir}" was not found in this repo`);
    }

    // 2. Figure out how to build it (looking inside buildDir, which is repoDir itself if no subDir given).
    updateJob(jobId, { status: "building" });
    const { dockerfilePath, defaultPort } = await resolveDockerfile(buildDir);
    const containerPort = defaultPort || inferPortFromDockerfile(dockerfilePath) || 3000;

    const imageTag = `preview-${jobId}`;
    await ensureNetwork(NETWORK_NAME);
    await buildImage(buildDir, imageTag);

    // 3. Run it, sandboxed.
    updateJob(jobId, { status: "starting" });
    const { containerId, hostPort } = await runContainer({
      imageTag,
      containerPort,
      networkName: NETWORK_NAME,
    });
    updateJob(jobId, { containerId, imageTag, repoDir }); // save now so cleanup can find it even if a later step fails

    // Give the app a chance to boot, and fail fast with real logs if it crashes
    // instead of letting ngrok time out with a confusing "connection refused".
    try {
      await waitForPort(hostPort, { timeoutMs: 40_000 });
    } catch (readinessErr) {
      const stillRunning = await isContainerRunning(containerId);
      const logs = await getContainerLogs(containerId);
      throw new Error(
        `${stillRunning ? "Container never started listening" : "Container exited before it started listening"} ` +
        `on port ${containerPort}.\n--- container logs ---\n${logs || "(no output)"}`
      );
    }

    // 4. Expose it publicly.
    const url = await openTunnel(jobId, hostPort);

    const expiresAt = Date.now() + TTL_MS;
    updateJob(jobId, { status: "ready", url, containerId, imageTag, repoDir, expiresAt });

    // 5. Schedule teardown.
    const timer = setTimeout(() => teardown(jobId), TTL_MS);
    updateJob(jobId, { timer });
  } catch (err) {
    updateJob(jobId, { status: "failed", error: err?.message || String(err) });
    await cleanupResources(jobId); // best-effort cleanup, but keep the record so the client can see the error

    // Remove the failed record after a short grace period so memory doesn't grow unbounded.
    const timer = setTimeout(() => jobs.delete(jobId), 5 * 60 * 1000);
    updateJob(jobId, { timer });
  }
}

// Tears down docker/ngrok resources for a job WITHOUT deleting the job record.
// Used both by full teardown() and by the failure path above.
async function cleanupResources(jobId) {
  const job = jobs.get(jobId);
  if (!job) return;

  if (job.timer) clearTimeout(job.timer);
  await closeTunnel(jobId);
  if (job.containerId) await stopAndRemoveContainer(job.containerId);
  if (job.imageTag) await removeImage(job.imageTag);
  if (job.repoDir) await fs.remove(job.repoDir).catch(() => {});
}

export async function teardown(jobId) {
  if (!jobs.has(jobId)) return;
  await cleanupResources(jobId);
  jobs.delete(jobId);
}

function updateJob(jobId, patch) {
  jobs.set(jobId, { ...(jobs.get(jobId) || {}), ...patch });
}

// Very rough Dockerfile EXPOSE parser for repo-supplied Dockerfiles.
function inferPortFromDockerfile(dockerfilePath) {
  try {
    const content = fs.readFileSync(dockerfilePath, "utf8");
    const match = content.match(/^EXPOSE\s+(\d+)/m);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}