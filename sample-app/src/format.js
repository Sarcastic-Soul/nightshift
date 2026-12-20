"use strict";

// pretty-ms >= 8 is ESM-only; require(esm) returns the namespace, so take its default export.
const { default: prettyMs } = require("pretty-ms");
const humanizeDuration = require("humanize-duration");
const pluralize = require("pluralize");
const dayjs = require("dayjs");
const debug = require("debug");

const NAMESPACE = "remindme";

/** Returns a `debug` logger under the `remindme:*` namespace. */
function logger(name) {
  return debug(`${NAMESPACE}:${name}`);
}

const log = logger("format");

/** Short duration such as "2h" (only the largest unit). */
function formatDuration(ms) {
  log("formatDuration %d", ms);
  return prettyMs(ms, { compact: true });
}

/** Long duration such as "2 hours, 30 minutes" (at most two units). */
function humanDuration(ms) {
  return humanizeDuration(ms, { largest: 2 });
}

/** "1 reminder", "3 reminders". */
function countLabel(n, word) {
  return pluralize(word, n, true);
}

/** Day label such as "Mon 21 Dec" in local time. */
function formatDay(date) {
  return dayjs(date).format("ddd D MMM");
}

module.exports = { formatDuration, humanDuration, countLabel, formatDay, logger };
