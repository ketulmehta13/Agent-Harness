import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: true,
  // The E2E suite builds into its own folder, so it never clobbers a running `next dev` (.next).
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // Workspace packages export TS source; only types are imported, but let Next compile them if needed.
  transpilePackages: ["@harness/shared"],
};

export default config;
