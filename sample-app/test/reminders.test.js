"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createReminder, sortByDue, timeLeft } = require("../src/reminders");
const { render } = require("../src/index");

const now = new Date(2026, 11, 21, 22, 0);

test("createReminder works out the due time and label", () => {
  const reminder = createReminder("  Deploy  ", "2h", now);
  assert.equal(reminder.text, "Deploy");
  assert.equal(reminder.due.getTime(), now.getTime() + 2 * 60 * 60 * 1000);
  assert.equal(reminder.dueLabel, "2026-12-22 00:00");
});

test("createReminder rejects empty text and bad delays", () => {
  assert.throws(() => createReminder("", "2h", now), /needs some text/);
  assert.throws(() => createReminder("x", "soon", now), /Cannot understand/);
  assert.throws(() => createReminder("x", "-5m", now), /Cannot understand/);
});

test("sortByDue puts the soonest first and leaves the input alone", () => {
  const later = createReminder("later", "3h", now);
  const sooner = createReminder("sooner", "10m", now);
  const input = [later, sooner];
  assert.deepEqual(sortByDue(input).map((r) => r.text), ["sooner", "later"]);
  assert.deepEqual(input.map((r) => r.text), ["later", "sooner"]);
});

test("timeLeft reads naturally", () => {
  const reminder = createReminder("x", "2h", now);
  assert.equal(timeLeft(reminder, now), "in 2h");
  assert.equal(timeLeft(reminder, new Date(now.getTime() + 3 * 60 * 60 * 1000)), "overdue");
});

test("render lists reminders soonest first", () => {
  const output = render([createReminder("b", "2h", now), createReminder("a", "1h", now)], now);
  const lines = output.split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0], /a/);
  assert.match(lines[1], /b/);
});
