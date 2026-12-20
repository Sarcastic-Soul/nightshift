"use strict";

const ms = require("ms");
// date-fns 2.x lets each function be required on its own; newer majors change this.
const format = require("date-fns/format");
const addMilliseconds = require("date-fns/addMilliseconds");

/**
 * Builds a reminder from a human delay such as "2h" or "30m".
 * @param {string} text what to remind about
 * @param {string} delay a duration `ms` understands
 * @param {Date} now the current time
 */
function createReminder(text, delay, now) {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (trimmed === "") {
    throw new Error("A reminder needs some text");
  }
  const delayMs = ms(delay);
  if (typeof delayMs !== "number" || !Number.isFinite(delayMs) || delayMs <= 0) {
    throw new Error(`Cannot understand the delay "${delay}"`);
  }
  const due = addMilliseconds(now, delayMs);
  return { text: trimmed, due, dueLabel: format(due, "yyyy-MM-dd HH:mm") };
}

/** Sorts reminders soonest first without changing the input. */
function sortByDue(reminders) {
  return [...reminders].sort((a, b) => a.due.getTime() - b.due.getTime());
}

/** How long until a reminder is due, in words, e.g. "in 2h". */
function timeLeft(reminder, now) {
  const left = reminder.due.getTime() - now.getTime();
  return left <= 0 ? "overdue" : `in ${ms(left)}`;
}

module.exports = { createReminder, sortByDue, timeLeft };
