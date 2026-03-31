import { execSync, spawn } from "node:child_process";
import { existsSync, unlinkSync, copyFileSync } from "node:fs";
import path from "node:path";

const ports = [3000, 8080, 4096, 5173, 5174, 5175, 5176];
const children = [];
let shuttingDown = false;

function cleanupPorts() {
  for (const port of ports) {
    let pids = "";
    try {
      pids = execSync(`lsof -ti tcp:${port}`, {
        stdio: ["ignore", "pipe", "ignore"],
      })
        .toString()
        .trim();
    } catch {
      pids = "";
    }

    if (!pids) continue;

    const pidList = pids.split("\n").filter(Boolean).join(" ");
    try {
      execSync(`kill -9 ${pidList}`, { stdio: "ignore" });
    } catch {
      // keep best-effort cleanup
    }
  }
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  for (const child of children) {
    if (!child?.pid) continue;
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      // child may already be gone
    }
  }

  setTimeout(() => {
    for (const child of children) {
      if (!child?.pid) continue;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // child may already be gone
      }
    }
    cleanupPorts();
    process.exit(exitCode);
  }, 500);
}

function startService(label, cmd, args, options = {}) {
  const child = spawn(cmd, args, {
    stdio: "inherit",
    detached: true,
    ...options,
  });

  child.on("error", (error) => {
    console.error(`[${label}] failed to start:`, error);
    shutdown(1);
  });

  child.on("exit", (code) => {
    if (shuttingDown) return;
    console.log(`[${label}] exited with code ${code ?? "unknown"}, cleaning up...`);
    shutdown(typeof code === "number" ? code : 1);
  });

  children.push(child);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("SIGHUP", () => shutdown(0));
process.on("uncaughtException", (error) => {
  console.error("uncaughtException:", error);
  shutdown(1);
});

const workspaceDir = process.cwd();
const rootEnvPath = path.join(workspaceDir, ".env");
const apiEnvPath = path.join(workspaceDir, "apps/api/.env");
const hasApiEnv = existsSync(apiEnvPath);

if (!hasApiEnv) {
  console.error("Missing apps/api/.env. Please create it before running dev:all.");
  process.exit(1);
}

cleanupPorts();

// Health-check OpenCode DB; reset if foreign-key integrity is broken.
const opencodeDbPath =
  process.env.OPENCODE_DB || path.join(workspaceDir, ".opencode-e2e.db");
if (existsSync(opencodeDbPath)) {
  try {
    const out = execSync(`sqlite3 "${opencodeDbPath}" "PRAGMA foreign_key_check;"`, {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
    })
      .toString()
      .trim();
    if (out) {
      console.warn(
        `[db-check] Foreign-key violations detected in ${opencodeDbPath}. Resetting...`,
      );
      const backupPath = `${opencodeDbPath}.bak.${Date.now()}`;
      copyFileSync(opencodeDbPath, backupPath);
      for (const suffix of ["", "-shm", "-wal"]) {
        try { unlinkSync(opencodeDbPath + suffix); } catch {}
      }
      console.log(`[db-check] Backed up to ${backupPath}, DB will be recreated on startup.`);
    } else {
      console.log("[db-check] OpenCode DB integrity OK.");
    }
  } catch (e) {
    console.warn(`[db-check] Could not verify DB integrity (${e.message}). Proceeding anyway.`);
  }
}

console.log("Starting OpenCode + API + Web with auto-clean...");

const defaultSkillsCatalog = path.join(workspaceDir, "apps/api/fixtures/skills-catalog");
const sharedEnv = {
  ...process.env,
  SKILLS_GIT_BASE: process.env.SKILLS_GIT_BASE || defaultSkillsCatalog,
  AUTH_DEV_JWT_SUB: process.env.AUTH_DEV_JWT_SUB || "1",
  OPENCODE_DB: process.env.OPENCODE_DB || path.join(workspaceDir, ".opencode-e2e.db"),
  INTERNAL_SERVICE_TOKEN: process.env.INTERNAL_SERVICE_TOKEN || "dev-internal-service-token",
};

const opencodeDirectory = process.env.OPENCODE_DIRECTORY || workspaceDir;
const envForApi = {
  ...sharedEnv,
  SANDBOX_PROXY_BASE_URL: process.env.SANDBOX_PROXY_BASE_URL || "http://127.0.0.1:8080",
  OPENCODE_BASE_URL: process.env.OPENCODE_BASE_URL || "http://127.0.0.1:8080/opencode",
  OPENCODE_DIRECTORY: opencodeDirectory,
};

const envForProxy = {
  ...sharedEnv,
  OPENCODE_BASE_URL: process.env.PROXY_OPENCODE_BASE_URL || "http://127.0.0.1:4096",
  OPENCODE_DIRECTORY: opencodeDirectory,
};

const sourceEnvCmd = existsSync(rootEnvPath)
  ? `set -a; source "${rootEnvPath}"; source "${apiEnvPath}"; set +a;`
  : `set -a; source "${apiEnvPath}"; set +a;`;
startService(
  "opencode",
  "zsh",
  ["-lc", `${sourceEnvCmd} opencode serve --hostname 127.0.0.1 --port 4096`],
  { env: sharedEnv },
);
startService("proxy", "npm", ["run", "dev", "-w", "proxy"], { env: envForProxy });
startService("api", "npm", ["run", "dev:api"], { env: envForApi });
startService("web", "npm", ["run", "dev:web"], { env: envForApi });
