"use strict";

const assert = require("node:assert/strict");
const { createReminder } = require("../src/reminders");
const { summary } = require("../src/index");
const { NOW, eachCase } = require("./support");

eachCase(
  "summary",
  [
    { name: "no reminders", delays: [], expected: "0 reminders, nothing upcoming" },
    { name: "one reminder", delays: ["45m"], expected: "1 reminder, next in 45m" },
    { name: "picks the soonest", delays: ["8h", "45m", "10h"], expected: "3 reminders, next in 45m" }
  ],
  (row) => {
    const reminders = row.delays.map((delay) => createReminder("x", delay, NOW));
    assert.equal(summary(reminders, NOW), row.expected);
  }
);

eachCase(
  "summary when everything is overdue",
  [{ name: "later now", delays: ["1h"], expected: "1 reminder, nothing upcoming" }],
  (row) => {
    const reminders = row.delays.map((delay) => createReminder("x", delay, NOW));
    assert.equal(summary(reminders, new Date(NOW.getTime() + 2 * 60 * 60 * 1000)), row.expected);
  }
);
