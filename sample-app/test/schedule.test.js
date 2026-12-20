"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { nextRuns, isValidCron } = require("../src/schedule");
const { NOW, eachCase } = require("./support");

// NOW is Monday 2026-12-21 22:00 UTC.
eachCase(
  "nextRuns",
  [
    {
      name: "weekday mornings",
      expr: "0 9 * * 1-5",
      count: 3,
      expected: ["2026-12-22T09:00:00.000Z", "2026-12-23T09:00:00.000Z", "2026-12-24T09:00:00.000Z"]
    },
    {
      name: "every 30 minutes",
      expr: "*/30 * * * *",
      count: 2,
      expected: ["2026-12-21T22:30:00.000Z", "2026-12-21T23:00:00.000Z"]
    },
    { name: "Friday only", expr: "0 17 * * 5", count: 1, expected: ["2026-12-25T17:00:00.000Z"] },
    { name: "zero runs", expr: "0 9 * * *", count: 0, expected: [] }
  ],
  (row) => {
    const runs = nextRuns(row.expr, NOW, row.count);
    assert.ok(runs.every((run) => run instanceof Date));
    assert.deepEqual(runs.map((run) => run.toISOString()), row.expected);
  }
);

test("nextRuns rejects a bad expression and a bad count", () => {
  assert.throws(() => nextRuns("61 * * * *", NOW, 1));
  assert.throws(() => nextRuns("0 9 * * *", NOW, -1), RangeError);
});

test("isValidCron", () => {
  assert.equal(isValidCron("0 9 * * 1-5"), true);
  assert.equal(isValidCron("not a cron"), false);
});
