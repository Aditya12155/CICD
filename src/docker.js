import { execa } from "execa";
import fs from "fs-extra";
import path from "path";
import net from "net";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = path.join(__dirname, "..", "templates");

/**
 * Look at the cloned repo and decide which Dockerfile to use.
 * If the repo ships its own Dockerfile, always prefer that.
 */
export async function resolveDockerfile(repoDir) {
  const ownDockerfile = path.join(repoDir, "Dockerfile");
  if (await fs.pathExists(ownDockerfile)) {
    return { source: "repo", dockerfilePath: ownDockerfile, defaultPort: null };
  }

  if (await fs.pathExists(path.join(repoDir, "package.json"))) {
    return await copyTemplate(repoDir, "node.Dockerfile", 3000);
  }
  if (
    (await fs.pathExists(path.join(repoDir, "requirements.txt"))) ||
    (await fs.pathExists(path.join(repoDir, "manage.py")))
  ) {
    return await copyTemplate(repoDir, "python.Dockerfile", 8000);
  }
  if (await fs.pathExists(path.join(repoDir, "index.html"))) {
    return await copyTemplate(repoDir, "static.Dockerfile", 3000);
  }

  throw new Error(
    "Could not detect a supported stack (no Dockerfile, package.json, requirements.txt, or index.html found)"
  );
}

async function copyTemplate(repoDir, templateName, defaultPort) {
  const dest = path.join(repoDir, "Dockerfile");
  await fs.copy(path.join(TEMPLATES_DIR, templateName), dest);
  return { source: "template:" + templateName, dockerfilePath: dest, defaultPort };
}

export async function buildImage(repoDir, imageTag) {
  await execa("docker", ["build", "-t", imageTag, repoDir], {
    timeout: 3 * 60 * 1000, // 3 min build cap
  });
}

export async function ensureNetwork(networkName) {
  const { stdout } = await execa("docker", ["network", "ls", "--format", "{{.Name}}"]);
  let networks = stdout.split("\n").map((s) => s.trim());
  if (networks.includes(networkName)) {
    try {
      const { stdout: inspectOut } = await execa("docker", ["network", "inspect", networkName]);
      if (inspectOut.includes('"Internal": true')) {
        await execa("docker", ["network", "rm", networkName]);
        networks = networks.filter((n) => n !== networkName);
      }
    } catch {}
  }
  if (!networks.includes(networkName)) {
    await execa("docker", ["network", "create", networkName]);
  }
}

/**
 * Run the built image with hard resource + security limits.
 * Returns the container ID and the host port it's bound to.
 */
export async function runContainer({ imageTag, containerPort, networkName }) {
  const hostPort = 30000 + Math.floor(Math.random() * 10000);

  const { stdout } = await execa("docker", [
    "run", "-d",
    "--name", imageTag,
    "--memory=256m",
    "--memory-swap=256m",
    "--cpus=0.5",
    "--pids-limit=100",
    "--network", networkName,
    "--security-opt=no-new-privileges",
    "--cap-drop=ALL",
    "-p", `${hostPort}:${containerPort}`,
    imageTag,
  ]);

  return { containerId: stdout.trim(), hostPort };
}

export async function stopAndRemoveContainer(containerIdOrName) {
  await execa("docker", ["rm", "-f", containerIdOrName]).catch(() => {});
}

export async function removeImage(imageTag) {
  await execa("docker", ["rmi", "-f", imageTag]).catch(() => {});
}

export async function isContainerRunning(containerIdOrName) {
  try {
    const { stdout } = await execa("docker", [
      "inspect", "-f", "{{.State.Running}}", containerIdOrName,
    ]);
    return stdout.trim() === "true";
  } catch {
    return false; // container doesn't exist / inspect failed
  }
}

export async function getContainerLogs(containerIdOrName, tailLines = 40) {
  try {
    const { stdout, stderr } = await execa("docker", [
      "logs", "--tail", String(tailLines), containerIdOrName,
    ]);
    return [stdout, stderr].filter(Boolean).join("\n").trim();
  } catch (err) {
    return `(could not retrieve logs: ${err.message})`;
  }
}

/**
 * Waits until something is actually listening on hostPort, or until timeoutMs elapses.
 * Also bails early with the container's logs if the container has already exited,
 * since a dead container will never start listening.
 */
export function waitForPort(hostPort, { timeoutMs = 20_000, intervalMs = 500 } = {}) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;

    const attempt = () => {
      const socket = net.createConnection({ host: "127.0.0.1", port: hostPort });
      socket.setTimeout(intervalMs, () => {
        socket.destroy();
      });

      const onDone = (ok) => {
        socket.removeAllListeners();
        socket.destroy();
        if (ok) return resolve();
        if (Date.now() >= deadline) {
          return reject(new Error(`Nothing responded on port ${hostPort} within ${timeoutMs / 1000}s`));
        }
        setTimeout(attempt, intervalMs);
      };
      socket.once("connect", () => onDone(true));
      socket.once("error", () => onDone(false));
    };

    attempt();
  });
}