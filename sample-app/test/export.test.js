"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { toCsv, toMarkdownDigest, toHtmlDigest } = require("../src/export");
const { reminder } = require("./support");

const reminders = [
  reminder("Deploy", "2026-12-22 00:00"),
  reminder("Ship, then \"rest\"", "2026-12-22 08:00", "lead@example.com")
];

test("toCsv writes a header row and one quoted-as-needed row per reminder", () => {
  assert.equal(
    toCsv(reminders),
    [
      "text,dueLabel,owner",
      "Deploy,2026-12-22 00:00,ops@example.com",
      '"Ship, then ""rest""",2026-12-22 08:00,lead@example.com',
      ""
    ].join("\n")
  );
});

test("toCsv with no reminders is just the header", () => {
  assert.equal(toCsv([]), "text,dueLabel,owner\n");
});

test("toMarkdownDigest escapes titles before building Markdown", () => {
  const markdown = toMarkdownDigest([reminder("<b>Fix</b> & ship")]);
  assert.equal(
    markdown,
    "# Reminder digest\n\n- **&lt;b&gt;Fix&lt;/b&gt; &amp; ship** (due 2026-12-22 00:00)\n"
  );
});

test("toHtmlDigest renders the digest with marked and keeps titles escaped", () => {
  const html = toHtmlDigest([reminder("<b>Fix</b> & ship")], "Tonight");
  assert.match(html, /<h1[^>]*>Tonight<\/h1>/);
  assert.ok(html.includes("<ul>"));
  assert.ok(html.includes("<li><strong>&lt;b&gt;Fix&lt;/b&gt; &amp; ship</strong> (due 2026-12-22 00:00)</li>"));
  assert.ok(!html.includes("<b>Fix</b>"));
});

test("toHtmlDigest says when nothing is due", () => {
  assert.ok(toHtmlDigest([]).includes("<em>Nothing due.</em>"));
});
