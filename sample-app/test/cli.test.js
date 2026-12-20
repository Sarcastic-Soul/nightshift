"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { buildProgram, parseQuickFlags } = require("../src/cli");
const { NOW } = require("./support");

/** Runs the CLI against an in-memory store and collects its output. */
function run(args, store = []) {
  const lines = [];
  buildProgram({ store, now: NOW, out: (line) => lines.push(line) }).parse(args, { from: "user" });
  return { store, lines };
}

const ADD = ["add", "Deploy", "--in", "2h", "--owner", "ops@example.com"];

test("add reads --in and --owner from the command object", () => {
  const { store, lines } = run(ADD);
  assert.equal(store.length, 1);
  assert.equal(store[0].text, "Deploy");
  assert.equal(store[0].owner, "ops@example.com");
  assert.equal(store[0].due.getTime(), NOW.getTime() + 2 * 60 * 60 * 1000);
  assert.match(lines[0], /^Added "Deploy" for ops@example\.com, due /);
});

test("add rejects input that fails validation", () => {
  assert.throws(
    () => run(["add", "Deploy", "--in", "2h", "--owner", "nope"]),
    /Invalid reminder: owner: Owner must be an email address/
  );
});

test("add requires --owner", () => {
  assert.throws(() => run(["add", "Deploy", "--in", "2h"]), { code: "commander.missingMandatoryOptionValue" });
});

test("list renders stored reminders", () => {
  const { store } = run(ADD);
  const { lines } = run(["list"], store);
  assert.match(lines[0], /Deploy/);
  assert.match(lines[0], /in 2h/);
});

test("export --format csv and html", () => {
  const { store } = run(ADD);
  const csv = run(["export", "--format", "csv"], store).lines[0];
  assert.match(csv, /^text,dueLabel,owner\nDeploy,[\d-]+ [\d:]+,ops@example\.com\n$/);
  const html = run(["export", "--format", "html"], store).lines[0];
  assert.ok(html.includes("<strong>Deploy</strong>"));
  assert.throws(() => run(["export", "--format", "pdf"], store), /Unknown export format "pdf"/);
});

test("parseQuickFlags reads flags with minimist", () => {
  assert.deepEqual(parseQuickFlags(["-q", "--now", "2026-12-21T22:00:00Z", "list"]), {
    quiet: true,
    now: NOW,
    rest: ["list"]
  });
  assert.deepEqual(parseQuickFlags(["list"]), { quiet: false, now: undefined, rest: ["list"] });
});
