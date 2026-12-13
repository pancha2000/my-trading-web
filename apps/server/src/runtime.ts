export const MIN_NODE_MAJOR = 22;
export const MIN_NODE_MINOR = 13;

export function assertSupportedNodeVersion(
  version: string = process.versions.node
): void {
  const clean = version.trim().replace(/^v/, "");
  const parts = clean.split(".");
  const major = Number(parts[0]);
  const minor = Number(parts[1] ?? 0);
  if (
    !Number.isFinite(major) ||
    !Number.isFinite(minor) ||
    major < MIN_NODE_MAJOR ||
    (major === MIN_NODE_MAJOR && minor < MIN_NODE_MINOR)
  ) {
    throw new Error(
      `Unsupported Node.js version v${clean}. Trading App server requires Node.js >=22.13 (built-in node:sqlite). Upgrade Node.js (see .nvmrc).`
    );
  }
}

if (process.env["NODE_ENV"] !== "test" && !process.env["VITEST"]) {
  try {
    assertSupportedNodeVersion();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
