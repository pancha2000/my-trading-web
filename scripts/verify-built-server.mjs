import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const ecosystem = require(path.join(repoRoot, "deploy", "ecosystem.config.cjs"));
const appCfg = ecosystem?.apps?.[0];
if (!appCfg?.cwd || !appCfg?.script) {
  throw new Error("Invalid deploy/ecosystem.config.cjs configuration");
}

function run() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [appCfg.script], {
      cwd: appCfg.cwd,
      env: {
        ...process.env,
        NODE_ENV: "production",
        HOST: "127.0.0.1",
        PORT: "0",
        DB_PATH: ":memory:",
        OWNER_PASSWORD:
          process.env["OWNER_PASSWORD"] ?? "verify-built-server-password-123",
        AUTH_SECRET:
          process.env["AUTH_SECRET"] ??
          "verify-built-server-auth-secret-32-characters-min",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const cleanup = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!child.killed) {
        child.kill();
      }
      if (err) reject(err);
      else resolve();
    };

    const timer = setTimeout(() => {
      cleanup(
        new Error(
          `Timed out waiting for built server health check.\nstdout:\n${stdout}\nstderr:\n${stderr}`
        )
      );
    }, 10_000);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      const match = /Server listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout);
      if (!match) return;
      const baseUrl = match[1];
      fetch(`${baseUrl}/api/health`)
        .then(async (res) => {
          if (!res.ok) {
            throw new Error(`Health check returned HTTP ${String(res.status)}`);
          }
          const body = await res.json();
          if (!body || body.ok !== true || typeof body.serverTime !== "number") {
            throw new Error(`Unexpected health payload: ${JSON.stringify(body)}`);
          }
          console.log(`Built server verified via plain node at ${baseUrl}/api/health -> ${JSON.stringify(body)}`);
          cleanup();
        })
        .catch((err) => cleanup(err));
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    child.on("exit", (code) => {
      if (!settled) {
        cleanup(
          new Error(
            `Built server exited unexpectedly with code ${String(code)}.\nstdout:\n${stdout}\nstderr:\n${stderr}`
          )
        );
      }
    });
  });
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
