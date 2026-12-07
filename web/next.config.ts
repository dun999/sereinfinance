import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    root: path.resolve(__dirname),
    // @anchor-lang/core's browser build keeps a lazy require("fs") for its Node-only wallet helper.
    resolveAlias: { fs: { browser: "./lib/empty.js" } },
  },
};

export default nextConfig;
