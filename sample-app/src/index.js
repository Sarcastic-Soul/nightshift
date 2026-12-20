"use strict";

const chalk = require("chalk");
const { createReminder, sortByDue, timeLeft } = require("./reminders");

/** Renders a reminder list for the terminal. */
function render(reminders, now) {
  return sortByDue(reminders)
    .map((r) => `${chalk.bold(r.dueLabel)}  ${r.text}  ${chalk.dim(timeLeft(r, now))}`)
    .join("\n");
}

if (require.main === module) {
  const now = new Date();
  const reminders = [
    createReminder("Review the Night Shift pull requests", "8h", now),
    createReminder("Stand-up", "10h", now),
    createReminder("Stretch", "45m", now)
  ];
  console.log(render(reminders, now));
}

module.exports = { render };
