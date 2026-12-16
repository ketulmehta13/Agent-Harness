import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: true,
  // Workspace packages export TS source; only types are imported, but let Next compile them if needed.
  transpilePackages: ["@harness/shared"],
};

export default config;
