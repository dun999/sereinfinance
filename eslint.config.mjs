import next from "@next/eslint-plugin-next";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

const solana = ["@solana/*", "@serein/protocol", "@anchor-lang/*"];

export default tseslint.config(
  { ignores: ["**/node_modules/**", "**/.next/**", "**/target/**", "**/.anchor/**", "protocol/sdk/src/idl/**", "web/next-env.d.ts", "audit/**", "pitch/**", "site/**", ".snapshots/**", "references/**"] },
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["web/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks, "@next/next": next },
    rules: {
      // Hook rules that hold without the React Compiler. The compiler-only rules (set-state-in-effect,
      // immutability, preserve-manual-memoization) are off because this app does not use the compiler.
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
      ...next.configs.recommended.rules,
      ...next.configs["core-web-vitals"].rules,
    },
    settings: { next: { rootDir: "web/" } },
  },
  // Import boundaries. The landing page stays free of wallet and chain code, the dev-only test
  // wallet is reachable only through the app provider, and the SDK never depends on its consumers.
  {
    files: ["web/components/*.tsx", "web/app/page.tsx", "web/app/layout.tsx", "web/lib/**/*.ts"],
    ignores: ["web/lib/test-wallet.ts", "web/lib/app-config.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [
          { group: ["@/components/app/*", "./app/*", ...solana], message: "Landing code must not pull in the trading app or chain libraries." },
          { group: ["@/lib/test-wallet"], message: "The test wallet is registered only by components/app/state.tsx." },
        ],
      }],
    },
  },
  {
    files: ["web/components/app/**/*.{ts,tsx}", "web/app/app/**/*.tsx"],
    ignores: ["web/components/app/state.tsx"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{ group: ["@/lib/test-wallet"], message: "The test wallet is registered only by components/app/state.tsx." }],
      }],
    },
  },
  {
    files: ["protocol/sdk/src/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{ group: ["../../scripts/*", "../scripts/*", "**/web/**", "@/*"], message: "The SDK must not import its consumers." }],
      }],
    },
  },
  {
    files: ["**/*.cjs"],
    languageOptions: { sourceType: "commonjs" },
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
);
