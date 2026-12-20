"use strict";

const yaml = require("js-yaml");
const dotenv = require("dotenv");
const merge = require("lodash/merge");
const semver = require("semver");

const SUPPORTED_CONFIG_RANGE = "^1.0.0";

const DEFAULTS = Object.freeze({
  configVersion: "1.0.0",
  team: "Night Shift",
  defaultDelay: "1h",
  digest: { title: "Reminder digest", maxItems: 20 }
});

/** Maps `.env` keys to the config paths they override. */
const ENV_KEYS = {
  REMINDME_TEAM: (value) => ({ team: value }),
  REMINDME_DEFAULT_DELAY: (value) => ({ defaultDelay: value }),
  REMINDME_DIGEST_TITLE: (value) => ({ digest: { title: value } })
};

function envOverrides(envText) {
  const parsed = dotenv.parse(envText || "");
  return Object.keys(ENV_KEYS)
    .filter((key) => parsed[key] !== undefined)
    .reduce((acc, key) => merge(acc, ENV_KEYS[key](parsed[key])), {});
}

/**
 * Loads team settings: defaults, then YAML, then `.env` overrides.
 * @param {{ yamlText?: string, envText?: string }} sources
 */
function loadConfig({ yamlText = "", envText = "" } = {}) {
  const fromYaml = yaml.safeLoad(yamlText) || {};
  if (typeof fromYaml !== "object" || Array.isArray(fromYaml)) {
    throw new TypeError("The config file must contain a YAML mapping");
  }
  const config = merge({}, DEFAULTS, fromYaml, envOverrides(envText));
  const version = String(config.configVersion);
  if (!semver.valid(version) || !semver.satisfies(version, SUPPORTED_CONFIG_RANGE)) {
    throw new Error(
      `Unsupported configVersion "${version}": expected a version matching ${SUPPORTED_CONFIG_RANGE}`
    );
  }
  return config;
}

module.exports = { loadConfig, DEFAULTS };
