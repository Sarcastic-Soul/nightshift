"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createReminder } = require("../src/reminders");
const { summary } = require("../src/index");
const { NOW } = require("./support");

for (const row of [
    { name: "no reminders", delays: [], expected: "0 reminders, nothing upcoming" },
    { name: "one reminder", delays: ["45m"], expected: "1 reminder, next in 45m" },
    { name: "picks the soonest", delays: ["8h", "45m", "10h"], expected: "3 reminders, next in 45m" }
]) {
  test(`summary: ${row.name}`, () => {
    const reminders = row.delays.map((delay) => createReminder("x", delay, NOW));
    assert.equal(summary(reminders, NOW), row.expected);
  });
}

for (const row of [{ name: "later now", delays: ["1h"], expected: "1 reminder, nothing upcoming" }]) {
  test(`summary when everything is overdue: ${row.name}`, () => {
    const reminders = row.delays.map((delay) => createReminder("x", delay, NOW));
    assert.equal(summary(reminders, new Date(NOW.getTime() + 2 * 60 * 60 * 1000)), row.expected);
  });
}
