import { execSync, spawn } from "node:child_process";

const ports = [3000, 5173, 5174, 5175, 5176];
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
      // ignore cleanup failures, continue best-effort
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

function startService(label, args) {
  const child = spawn("npm", args, {
    stdio: "inherit",
    detached: true,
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

cleanupPorts();
console.log("Starting test dev servers with auto-clean...");
startService("api", ["run", "dev:api"]);
startService("web", ["run", "dev:web"]);
