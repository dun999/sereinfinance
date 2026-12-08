const assert = require("node:assert/strict");
const { before, test } = require("node:test");
const path = require("node:path");
const { createRequire } = require("node:module");
const { build } = require("esbuild");

const web = path.resolve(__dirname, "../../web");
const ample = (1n << 64n) - 1n;
let useDerived;
let app;

// Compile the ticket's real hook and SDK barrel. Supply the wallet/provider state in memory.
before(async () => {
  const bundle = await build({
    absWorkingDir: web,
    entryPoints: ["components/app/derive.ts"],
    bundle: true,
    packages: "external",
    platform: "node",
    format: "cjs",
    alias: { "@serein/protocol": "../protocol/sdk/src/index.ts" },
    write: false,
    plugins: [{
      name: "app-state-fixture",
      setup(builder) {
        builder.onResolve({ filter: /^\.\/state$/ }, ({ importer }) =>
          importer === path.join(web, "components/app/derive.ts")
            ? { path: "app-state", namespace: "fixture" } : undefined);
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, () =>
          ({ contents: "export const useApp = getAppFixture" }));
      },
    }],
  });
  const entry = { exports: {} };
  const load = new Function("module", "exports", "require", "getAppFixture", bundle.outputFiles[0].text);
  load(entry, entry.exports, createRequire(path.join(web, "package.json")), () => app);
  useDerived = entry.exports.useDerived;
});

function drawable(principal, debt, premiumPpm, cash) {
  app = {
    protocol: {
      config: { premiumPpm, haircutPpm: 800_000, lpHurdlePpm: 80_000 },
      liquidity: { lpCashE6: cash },
      strategy: { blendedFloorPpm: 28_600, blendedApyPpm: 35_000 },
    },
    user: { credit: { principalBasisE6: principal, debtE6: debt } },
  };
  return useDerived().drawable;
}

test("the ticket offers the last affordable base unit at each premium", () => {
  for (const premium of [0, 1, 12_345, 50_000, 333_333, 500_000, 999_999, 1_000_000]) {
    const cost = amount => amount + amount * BigInt(premium) / 1_000_000n;
    for (const principal of [20_000_000_000n, 1n << 62n]) {
      const { budget } = drawable(principal, 0n, premium, ample);
      for (const offset of [0n, budget / 2n]) {
        for (let i = 1n; i <= 67n; i++) {
          const room = offset + i;
          const { byBudget, max } = drawable(principal, budget - room, premium, 50n);
          assert.ok(cost(byBudget) <= room && cost(byBudget + 1n) > room);
          assert.equal(max, byBudget < 50n ? byBudget : 50n);
        }
      }
    }
  }
});

test("absent collateral, exhausted budget and empty LP cash", () => {
  app = {};
  assert.deepEqual(useDerived().drawable, { budget: 0n, byBudget: 0n, max: 0n });
  const principal = 20_000_000_000n;
  const { budget, byBudget, max } = drawable(principal, 0n, 50_000, 0n);
  assert.ok(byBudget > 0n);
  assert.equal(max, 0n);
  for (const debt of [budget, budget + 1n]) {
    assert.deepEqual(drawable(principal, debt, 50_000, ample), { budget, byBudget: 0n, max: 0n });
  }
});
