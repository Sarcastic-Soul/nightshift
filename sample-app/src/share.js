"use strict";

const { nanoid } = require("nanoid");
const slugify = require("slugify");
const { v4: uuidv4 } = require("uuid");

/** A short code people can paste to share a reminder. */
function shareCode() {
  return nanoid(10);
}

/** URL-friendly slug for a reminder title. */
function reminderSlug(title) {
  return slugify(title, { lower: true, strict: true });
}

/** A unique id for a stored reminder. */
function newReminderId() {
  return uuidv4();
}

module.exports = { shareCode, reminderSlug, newReminderId };
