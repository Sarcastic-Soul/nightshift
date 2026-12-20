"use strict";

const { stringify } = require("csv-stringify/sync");
const { marked } = require("marked");
const escapeHtml = require("escape-html");

const CSV_COLUMNS = ["text", "dueLabel", "owner"];

/** CSV with a header row and one row per reminder. */
function toCsv(reminders) {
  const rows = reminders.map((r) => CSV_COLUMNS.map((column) => r[column] ?? ""));
  return stringify([CSV_COLUMNS, ...rows]);
}

/** Markdown digest of reminders; titles are HTML-escaped first. */
function toMarkdownDigest(reminders, title = "Reminder digest") {
  const items = reminders.map((r) => `- **${escapeHtml(r.text)}** (due ${r.dueLabel})`);
  const body = items.length > 0 ? items.join("\n") : "_Nothing due._";
  return `# ${escapeHtml(title)}\n\n${body}\n`;
}

/** HTML digest rendered from the Markdown digest with marked. */
function toHtmlDigest(reminders, title) {
  return marked(toMarkdownDigest(reminders, title));
}

module.exports = { toCsv, toMarkdownDigest, toHtmlDigest };
