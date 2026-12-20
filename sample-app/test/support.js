"use strict";

// Shared helpers for the test files (this file has no tests of its own).
const { test } = require("node:test");

/** A fixed "now" so no test depends on the real clock. */
const NOW = new Date(Date.UTC(2026, 11, 21, 22, 0));

/** Runs one named test per row of a table. */
function eachCase(prefix, cases, run) {
  for (const row of cases) {
    test(`${prefix}: ${row.name}`, () => run(row));
  }
}

/** A plain reminder object with a fixed due label (no timezone dependence). */
function reminder(text, dueLabel = "2026-12-22 00:00", owner = "ops@example.com") {
  return { text, dueLabel, owner, due: new Date(NOW.getTime() + 60 * 60 * 1000) };
}

module.exports = { NOW, eachCase, reminder };
