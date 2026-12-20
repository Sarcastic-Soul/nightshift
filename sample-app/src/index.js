"use strict";

const { default: chalk } = require("chalk"); // chalk 6 is ESM-only; require() returns the namespace
const { createReminder, sortByDue, timeLeft } = require("./reminders");
const { formatDuration, countLabel } = require("./format");

/** Renders a reminder list for the terminal. */
function render(reminders, now) {
  return sortByDue(reminders)
    .map((r) => `${chalk.bold(r.dueLabel)}  ${r.text}  ${chalk.dim(timeLeft(r, now))}`)
    .join("\n");
}

/** One-line summary, e.g. "3 reminders, next in 45m". */
function summary(reminders, now) {
  const upcoming = sortByDue(reminders).filter((r) => r.due.getTime() > now.getTime());
  const label = countLabel(reminders.length, "reminder");
  if (upcoming.length === 0) {
    return `${label}, nothing upcoming`;
  }
  return `${label}, next in ${formatDuration(upcoming[0].due.getTime() - now.getTime())}`;
}

if (require.main === module) {
  const now = new Date();
  const reminders = [
    createReminder("Review the Night Shift pull requests", "8h", now),
    createReminder("Stand-up", "10h", now),
    createReminder("Stretch", "45m", now)
  ];
  console.log(render(reminders, now));
  console.log(summary(reminders, now));
}

module.exports = { render, summary };
