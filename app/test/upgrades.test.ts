import assert from "node:assert/strict";
import { test } from "node:test";
import { branchName, classifyBump, parseOutdated, planUpgrades } from "../src/upgrades.js";

test("classifyBump names the kind of upgrade", () => {
  assert.equal(classifyBump("1.2.3", "1.2.4"), "patch");
  assert.equal(classifyBump("1.2.3", "1.3.0"), "minor");
  assert.equal(classifyBump("1.2.3", "2.0.0"), "major");
  assert.equal(classifyBump("2.0.0", "1.9.9"), "none");
  assert.equal(classifyBump("1.2.3", "1.2.3"), "none");
  assert.equal(classifyBump("git+https://x", "1.0.0"), "unknown");
});

test("parseOutdated reads npm's report, marks dev dependencies and skips uninstalled packages", () => {
  const json = JSON.stringify({
    zod: { current: "3.20.0", wanted: "3.20.0", latest: "4.1.0" },
    typescript: { current: "5.0.0", latest: "5.9.0" },
    missing: { wanted: "1.0.0", latest: "1.0.0" }
  });
  const outdated = parseOutdated(json, { dependencies: { zod: "3.20.0" }, devDependencies: { typescript: "5.0.0" } });
  assert.deepEqual(outdated, [
    { name: "typescript", current: "5.0.0", latest: "5.9.0", dev: true },
    { name: "zod", current: "3.20.0", latest: "4.1.0", dev: false }
  ]);
  assert.deepEqual(parseOutdated("", {}), []);
  assert.throws(() => parseOutdated("[]", {}), /did not return an object/);
});

test("planUpgrades goes safest first, honours the limit and skips what is done", () => {
  const outdated = [
    { name: "a-major", current: "1.0.0", latest: "2.0.0", dev: false },
    { name: "b-patch-dev", current: "1.0.0", latest: "1.0.1", dev: true },
    { name: "c-patch", current: "1.0.0", latest: "1.0.1", dev: false },
    { name: "d-minor", current: "1.0.0", latest: "1.1.0", dev: false },
    { name: "e-done", current: "1.0.0", latest: "1.0.5", dev: false }
  ];
  const plan = planUpgrades(outdated, { allowMajor: true, max: 3, alreadyHandled: new Set(["e-done@1.0.5"]) });
  assert.deepEqual(plan.selected.map((c) => c.name), ["c-patch", "b-patch-dev", "d-minor"]);
  assert.deepEqual(plan.skipped.map((s) => s.name).sort(), ["a-major", "e-done"]);

  const noMajor = planUpgrades(outdated, { allowMajor: false, max: 10, alreadyHandled: new Set() });
  assert.match(noMajor.skipped.find((s) => s.name === "a-major")?.reason ?? "", /NIGHTSHIFT_ALLOW_MAJOR/);
});

test("branchName is safe for scoped packages", () => {
  assert.equal(branchName({ name: "@types/node", to: "22.1.0" }), "nightshift/deps/types-node-22.1.0");
});
