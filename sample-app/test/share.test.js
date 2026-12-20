"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { shareCode, reminderSlug, newReminderId } = require("../src/share");
const { eachCase } = require("./support");

test("shareCode is a 10-character URL-safe nanoid", () => {
  const code = shareCode();
  assert.match(code, /^[\w-]{10}$/);
  assert.notEqual(shareCode(), code);
});

test("newReminderId is a v4 UUID", () => {
  const id = newReminderId();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(newReminderId(), id);
});

eachCase(
  "reminderSlug (slugify, lower + strict)",
  [
    { name: "spaces and case", title: "Deploy The App", expected: "deploy-the-app" },
    { name: "punctuation dropped", title: "Ship it! (today?)", expected: "ship-it-today" },
    { name: "symbols replaced", title: "Ops & Infra", expected: "ops-and-infra" }
  ],
  (row) => assert.equal(reminderSlug(row.title), row.expected)
);
