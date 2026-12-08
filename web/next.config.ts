import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  agentRules: false,
  cacheComponents: true,
  partialPrefetching: true,
  // The SDK is the npm workspace package in protocol/sdk, shipped as TypeScript source.
  transpilePackages: ["@serein/protocol"],
  turbopack: {
    // Workspace root, so the SDK and model snapshot outside web/ resolve.
    root: path.resolve(__dirname, ".."),
    // @anchor-lang/core's browser build keeps a lazy require("fs") for its Node-only wallet helper.
    resolveAlias: { fs: { browser: "./lib/empty.js" } },
  },
};

export default nextConfig;
