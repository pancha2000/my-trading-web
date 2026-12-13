import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, "..", "..", "..");

describe("built server plain-node runtime", () => {
  it("resolves @trading-app/engine to dist/index.js and serves /api/health under plain node without tsx", async () => {
    const script = `
      import { IncomingMessage, ServerResponse } from "node:http";
      import { Socket } from "node:net";
      import path from "node:path";
      import { pathToFileURL } from "node:url";

      const engineResolved = import.meta.resolve("@trading-app/engine");
      const distEntry = path.resolve(process.cwd(), "dist/index.js");
      const { createApp } = await import(pathToFileURL(distEntry).href);
      const app = createApp({ disableRateLimit: true });

      const socket = new Socket();
      const req = new IncomingMessage(socket);
      req.method = "GET";
      req.url = "/api/health";
      const res = new ServerResponse(req);
      let raw = "";
      const origWrite = res.write.bind(res);
      const origEnd = res.end.bind(res);
      res.write = (chunk, ...rest) => {
        if (chunk) raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
        return origWrite(chunk, ...rest);
      };
      const done = new Promise((resolve) => {
        res.end = (chunk, ...rest) => {
          if (chunk && typeof chunk !== "function") {
            raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
          }
          const out = origEnd(chunk, ...rest);
          resolve({
            engineResolved,
            status: res.statusCode,
            body: JSON.parse(raw),
          });
          return out;
        };
      });
      app(req, res);
      req.emit("end");
      const result = await done;
      console.log(JSON.stringify(result));
    `;

    const { stdout } = await execFileAsync(
      process.execPath,
      ["--input-type=module", "-e", script],
      {
        cwd: path.join(repoRoot, "apps", "server"),
        env: {
          ...process.env,
          NODE_ENV: "production",
          DB_PATH: ":memory:",
          OWNER_PASSWORD: "built-runtime-test-password-123",
          AUTH_SECRET: "built-runtime-test-auth-secret-at-least-32-chars",
        },
      }
    );

    const parsed = JSON.parse(stdout.trim()) as {
      engineResolved: string;
      status: number;
      body: { ok: boolean; serverTime: number };
    };
    expect(parsed.engineResolved).toMatch(/packages\/engine\/dist\/index\.js$/);
    expect(parsed.status).toBe(200);
    expect(parsed.body.ok).toBe(true);
    expect(typeof parsed.body.serverTime).toBe("number");
  });
});
