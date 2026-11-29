import express from "express";
import helmet from "helmet";
import compression from "compression";
import rateLimit from "express-rate-limit";

export function createApp() {
  const app = express();
  app.use(helmet());
  app.use(compression());
  app.use(
    rateLimit({
      windowMs: 60_000,
      limit: 120,
      standardHeaders: "draft-7",
      legacyHeaders: false,
    })
  );

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, serverTime: Date.now() });
  });

  return app;
}

const port = Number(process.env["PORT"] ?? 3001);
const host = process.env["HOST"] ?? "127.0.0.1";

if (process.env["NODE_ENV"] !== "test") {
  const app = createApp();
  app.listen(port, host, () => {
    console.log(`Server listening on http://${host}:${String(port)}`);
  });
}
