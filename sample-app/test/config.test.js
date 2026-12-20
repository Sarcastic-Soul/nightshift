"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { loadConfig, DEFAULTS } = require("../src/config");
const { eachCase } = require("./support");

const yamlText = [
  "configVersion: 1.2.0",
  "team: Platform",
  "digest:",
  "  maxItems: 5",
  "channels:",
  "  - ops",
  "  - oncall"
].join("\n");

test("loadConfig returns the defaults with no input", () => {
  assert.deepEqual(loadConfig(), DEFAULTS);
});

test("loadConfig parses YAML and deep-merges it over the defaults", () => {
  const config = loadConfig({ yamlText });
  assert.equal(config.team, "Platform");
  assert.deepEqual(config.channels, ["ops", "oncall"]);
  assert.deepEqual(config.digest, { title: "Reminder digest", maxItems: 5 });
  assert.equal(config.defaultDelay, "1h");
});

test("loadConfig applies .env overrides last", () => {
  const envText = "REMINDME_TEAM=Night crew\n# comment\nREMINDME_DIGEST_TITLE='Tonight'\nOTHER=x\n";
  const config = loadConfig({ yamlText, envText });
  assert.equal(config.team, "Night crew");
  assert.deepEqual(config.digest, { title: "Tonight", maxItems: 5 });
  assert.equal(config.OTHER, undefined);
});

eachCase(
  "loadConfig rejects",
  [
    { name: "a newer major configVersion", yamlText: "configVersion: 2.0.0", error: /Unsupported configVersion "2.0.0"/ },
    { name: "a pre-1.0 configVersion", yamlText: "configVersion: 0.9.0", error: /Unsupported configVersion/ },
    { name: "a non-semver configVersion", yamlText: "configVersion: latest", error: /Unsupported configVersion/ },
    { name: "a YAML list", yamlText: "- a\n- b", error: /YAML mapping/ },
    { name: "unsafe YAML tags", yamlText: "x: !!js/function 'function () {}'", error: /unknown tag/ }
  ],
  (row) => assert.throws(() => loadConfig({ yamlText: row.yamlText }), row.error)
);
