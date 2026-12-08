import assert from "node:assert/strict";
import test from "node:test";
import { months } from "../lib/serein";

test("recovery date distinguishes settled debt from zero or negative cash yield", () => {
  for (const principal of [0, 20_000]) {
    for (const apy of [-0.01, 0, 0.12]) {
      assert.equal(months(0, principal, apy), 0);
      if (principal === 0 || apy <= 0) assert.equal(months(100, principal, apy), Infinity);
    }
  }
  assert.ok(Math.abs(months(2_400, 20_000, Math.expm1(0.06)) - 24) < 1e-10);
});
