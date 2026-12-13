/* eslint-disable @typescript-eslint/no-require-imports */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const repoRoot = path.resolve(__dirname, "..");

function loadEnvFile(filePath) {
  const parsed = {};
  if (!fs.existsSync(filePath)) return parsed;
  const raw = fs.readFileSync(filePath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    parsed[key] = val;
  }
  return parsed;
}

const fileEnv = loadEnvFile(path.join(repoRoot, ".env"));
const logDir =
  process.env.LOG_DIR || fileEnv.LOG_DIR || path.join(repoRoot, "logs");
const defaultDbPath =
  process.env.DB_PATH ||
  fileEnv.DB_PATH ||
  path.join(repoRoot, "data", "trading-app.sqlite");

// PM2 memory limits (with worker_threads running heavy backtests/scans in a child V8 isolate):
// - 1 GB RAM VPS (+ 1 GB swap): PM2_MAX_OLD_SPACE_MB=480, PM2_MAX_MEMORY_RESTART=550M, CPU_WORKER_POOL_SIZE=1
// - 2 GB RAM VPS:              PM2_MAX_OLD_SPACE_MB=768, PM2_MAX_MEMORY_RESTART=900M, CPU_WORKER_POOL_SIZE=1 (or 2)
const rawMaxOldSpace = Number(
  process.env.PM2_MAX_OLD_SPACE_MB || fileEnv.PM2_MAX_OLD_SPACE_MB || 480
);
const maxOldSpaceMb =
  Number.isFinite(rawMaxOldSpace) && rawMaxOldSpace >= 256
    ? Math.floor(rawMaxOldSpace)
    : 480;
const maxMemoryRestart =
  process.env.PM2_MAX_MEMORY_RESTART ||
  fileEnv.PM2_MAX_MEMORY_RESTART ||
  "550M";

module.exports = {
  apps: [
    {
      name: "trading-app-server",
      cwd: path.join(repoRoot, "apps", "server"),
      script: "./dist/index.js",
      node_args: `--max-old-space-size=${String(maxOldSpaceMb)}`,
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_restarts: 10,
      min_uptime: "10s",
      restart_delay: 2000,
      exp_backoff_restart_delay: 200,
      max_memory_restart: maxMemoryRestart,
      kill_timeout: 5000,
      merge_logs: true,
      time: true,
      out_file: path.join(logDir, "server-out.log"),
      error_file: path.join(logDir, "server-err.log"),
      env: {
        NODE_ENV: "production",
        HOST: "127.0.0.1",
        PORT: "3001",
        DB_PATH: defaultDbPath,
        ...fileEnv,
      },
    },
  ],
};
