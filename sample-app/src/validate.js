"use strict";

const { z } = require("zod");
const ms = require("ms");
const validator = require("validator");
const { isValidCron } = require("./schedule");

function isValidDelay(delay) {
  const value = ms(delay);
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

const reminderInput = z.object({
  title: z.string().trim().min(1, "Title is required").max(200, "Title is too long"),
  delay: z.string().refine(isValidDelay, { message: 'Delay must look like "2h" or "30m"' }),
  owner: z
    .string({ error: (issue) => (issue.input === undefined ? "Required" : undefined) })
    .email("Owner must be an email address")
    .refine((value) => validator.isEmail(value), { message: "Owner email is not valid" }),
  schedule: z.string().refine(isValidCron, { message: "Schedule must be a cron expression" }).optional()
});

/**
 * Checks input for a new reminder.
 * @returns {{ ok: true, value: object } | { ok: false, errors: string[] }}
 */
function validateReminder(input) {
  const result = reminderInput.safeParse(input);
  if (result.success) {
    return { ok: true, value: result.data };
  }
  const errors = result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
  return { ok: false, errors };
}

module.exports = { validateReminder, reminderInput };
