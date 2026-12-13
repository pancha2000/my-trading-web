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

module.exports = {
  apps: [
    {
      name: "trading-app-server",
      cwd: path.join(repoRoot, "apps", "server"),
      script: "./dist/index.js",
      node_args: "--max-old-space-size=480",
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_restarts: 10,
      min_uptime: "10s",
      restart_delay: 2000,
      exp_backoff_restart_delay: 200,
      max_memory_restart: "450M",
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
