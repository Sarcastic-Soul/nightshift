"use strict";

const { Command } = require("commander");
const minimist = require("minimist");
const { createReminder, sortByDue } = require("./reminders");
const { validateReminder } = require("./validate");
const { toCsv, toHtmlDigest } = require("./export");
const { render } = require("./index");
const { logger } = require("./format");

const log = logger("cli");
const EXPORT_FORMATS = { csv: toCsv, html: toHtmlDigest };

/** Reads the global quick flags (`--quiet`, `--now <iso>`) with minimist. */
function parseQuickFlags(argv) {
  const flags = minimist(argv, { boolean: ["quiet"], string: ["now"], alias: { q: "quiet" } });
  return { quiet: flags.quiet, now: flags.now ? new Date(flags.now) : undefined, rest: flags._ };
}

/**
 * Builds the commander program. State lives in `store`, output goes to `out`,
 * and `now` is fixed so tests can drive it.
 */
function buildProgram({ store = [], out = (line) => console.log(line), now = new Date() } = {}) {
  const program = new Command();
  program.name("remindme").version("1.0.0").exitOverride();

  program
    .command("add <title>")
    .description("add a reminder")
    .requiredOption("--in <delay>", 'delay such as "2h"')
    .requiredOption("--owner <email>", "who owns the reminder")
    .action((title, cmd) => {
      // commander 6: options are properties on the command object.
      const checked = validateReminder({ title, delay: cmd.in, owner: cmd.owner });
      if (!checked.ok) {
        throw new Error(`Invalid reminder: ${checked.errors.join("; ")}`);
      }
      const reminder = { ...createReminder(title, cmd.in, now), owner: cmd.owner };
      log("add %s", reminder.text);
      store.push(reminder);
      out(`Added "${reminder.text}" for ${reminder.owner}, due ${reminder.dueLabel}`);
    });

  program
    .command("list")
    .description("list reminders, soonest first")
    .action(() => out(render(store, now)));

  program
    .command("export")
    .description("export reminders")
    .option("--format <format>", "csv or html", "csv")
    .action((cmd) => {
      const exporter = EXPORT_FORMATS[cmd.format];
      if (!exporter) {
        throw new Error(`Unknown export format "${cmd.format}"`);
      }
      out(exporter(sortByDue(store)));
    });

  return program;
}

if (require.main === module) {
  const { quiet } = parseQuickFlags(process.argv.slice(2));
  const out = quiet ? () => undefined : (line) => console.log(line);
  buildProgram({ out }).parse(process.argv.filter((arg) => arg !== "--quiet" && arg !== "-q"));
}

module.exports = { buildProgram, parseQuickFlags };
