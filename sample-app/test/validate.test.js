"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { validateReminder } = require("../src/validate");
const { eachCase } = require("./support");

const valid = { title: "  Deploy  ", delay: "2h", owner: "ops@example.com", schedule: "0 9 * * 1-5" };

test("validateReminder accepts good input and trims the title", () => {
  assert.deepEqual(validateReminder(valid), { ok: true, value: { ...valid, title: "Deploy" } });
});

test("validateReminder treats the schedule as optional", () => {
  const { schedule, ...withoutSchedule } = valid;
  assert.equal(schedule, valid.schedule);
  assert.equal(validateReminder(withoutSchedule).ok, true);
});

eachCase(
  "validateReminder lists zod errors as path: message",
  [
    { name: "empty title", input: { title: " " }, errors: ["title: Title is required"] },
    { name: "bad delay", input: { delay: "soon" }, errors: ['delay: Delay must look like "2h" or "30m"'] },
    { name: "bad cron", input: { schedule: "every day" }, errors: ["schedule: Schedule must be a cron expression"] },
    { name: "missing owner", input: { owner: undefined }, errors: ["owner: Required"] },
    {
      // zod's regex accepts this, but validator.isEmail rejects a local part over 64 characters.
      name: "owner only validator rejects",
      input: { owner: `${"a".repeat(65)}@example.com` },
      errors: ["owner: Owner email is not valid"]
    }
  ],
  (row) => assert.deepEqual(validateReminder({ ...valid, ...row.input }), { ok: false, errors: row.errors })
);

test("validateReminder reports every bad field", () => {
  const result = validateReminder({ title: "", delay: "-1h", owner: "nope" });
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes("title: Title is required"));
  assert.ok(result.errors.includes('delay: Delay must look like "2h" or "30m"'));
  assert.ok(result.errors.includes("owner: Owner must be an email address"));
});
