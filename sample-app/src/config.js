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

/**
 * js-yaml 5 loads with CORE_SCHEMA by default; add the tags js-yaml 3's
 * `safeLoad` (DEFAULT_SAFE_SCHEMA) accepted, but still no `!!js/*` tags.
 */
const SAFE_SCHEMA = yaml.CORE_SCHEMA.withTags(
  yaml.timestampTag,
  yaml.mergeTag,
  yaml.binaryTag,
  yaml.omapTag,
  yaml.pairsTag,
  yaml.setTag
);

function parseYaml(yamlText) {
  let documents;
  try {
    documents = yaml.loadAll(yamlText, { schema: SAFE_SCHEMA });
  } catch (err) {
    // js-yaml 5 reports "unknown scalar|sequence|mapping tag"; keep the
    // "unknown tag" wording js-yaml 3 used for rejected tags.
    if (err instanceof yaml.YAMLException && /^unknown (scalar|sequence|mapping) tag/.test(err.reason)) {
      throw new yaml.YAMLException(`unknown tag: ${err.reason}`, err.mark);
    }
    throw err;
  }
  // js-yaml 5's `load` throws on empty input; js-yaml 3 returned undefined.
  if (documents.length > 1) {
    throw new yaml.YAMLException("expected a single document in the stream, but found more");
  }
  return documents[0];
}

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
  const fromYaml = parseYaml(yamlText) || {};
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
