"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const debug = require("debug");
const { formatDuration, humanDuration, countLabel, formatDay, logger } = require("../src/format");
const { eachCase } = require("./support");

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

eachCase(
  "formatDuration (pretty-ms, compact)",
  [
    { name: "seconds", ms: 1500, expected: "1s" },
    { name: "minutes", ms: 45 * MINUTE, expected: "45m" },
    { name: "hours and minutes", ms: 2 * HOUR + 30 * MINUTE, expected: "2h" },
    { name: "days", ms: DAY + 3 * HOUR, expected: "1d" }
  ],
  (row) => assert.equal(formatDuration(row.ms), row.expected)
);

eachCase(
  "humanDuration (humanize-duration, two units)",
  [
    { name: "one unit", ms: 45 * MINUTE, expected: "45 minutes" },
    { name: "two units", ms: 2 * HOUR + 30 * MINUTE, expected: "2 hours, 30 minutes" },
    { name: "drops the third unit", ms: DAY + 3 * HOUR + 5 * MINUTE, expected: "1 day, 3 hours" }
  ],
  (row) => assert.equal(humanDuration(row.ms), row.expected)
);

eachCase(
  "countLabel (pluralize)",
  [
    { name: "zero", n: 0, word: "reminder", expected: "0 reminders" },
    { name: "one", n: 1, word: "reminder", expected: "1 reminder" },
    { name: "many", n: 3, word: "reminder", expected: "3 reminders" },
    { name: "irregular", n: 2, word: "person", expected: "2 people" }
  ],
  (row) => assert.equal(countLabel(row.n, row.word), row.expected)
);

test("formatDay (dayjs) uses a short weekday, day and month", () => {
  assert.equal(formatDay(new Date(2026, 11, 21, 12, 0)), "Mon 21 Dec");
  assert.equal(formatDay(new Date(2027, 0, 1, 12, 0)), "Fri 1 Jan");
});

test("logger (debug) uses the remindme namespace and can be enabled", () => {
  const log = logger("test");
  assert.equal(log.namespace, "remindme:test");
  debug.enable("remindme:*");
  try {
    assert.equal(debug.enabled("remindme:test"), true);
    assert.equal(debug.enabled("other:test"), false);
  } finally {
    debug.disable();
  }
});
