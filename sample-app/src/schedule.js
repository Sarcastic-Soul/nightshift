"use strict";

const { CronExpressionParser } = require("cron-parser");

/**
 * Lists the next `count` times a cron expression fires after `fromDate`.
 * Times are computed in UTC so results do not depend on the host timezone.
 * @param {string} cronExpr e.g. "0 9 * * 1-5"
 * @param {Date} fromDate the time to start counting from
 * @param {number} count how many runs to return
 * @returns {Date[]}
 */
function nextRuns(cronExpr, fromDate, count) {
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError("count must be a non-negative integer");
  }
  const interval = CronExpressionParser.parse(cronExpr, { currentDate: fromDate, tz: "UTC" });
  const runs = [];
  for (let i = 0; i < count; i += 1) {
    runs.push(interval.next().toDate());
  }
  return runs;
}

/** True when cron-parser accepts the expression. */
function isValidCron(cronExpr) {
  try {
    CronExpressionParser.parse(cronExpr);
    return true;
  } catch {
    // cron-parser throws on anything it cannot parse.
    return false;
  }
}

module.exports = { nextRuns, isValidCron };
