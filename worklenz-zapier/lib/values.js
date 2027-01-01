'use strict';

/**
 * Zapier turns a date field into a date and time with the user's own offset, such as
 * 2026-12-31T00:00:00+05:30. The day the user meant is the one written in the text;
 * converting to UTC first could move it to the day before.
 */
const toDateOnly = (z, value, label) => {
  if (value === undefined || value === null || value === '') return undefined;
  const match = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(String(value).trim());
  if (!match) throw new z.errors.Error(`${label} is not a date.`, 'invalid_date', 400);
  return match[1];
};

const toDateTime = (z, value, label) => {
  if (value === undefined || value === null || value === '') return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new z.errors.Error(`${label} is not a date.`, 'invalid_date', 400);
  }
  return date.toISOString();
};

/** A list field can arrive as one value when it is filled from an earlier step. */
const toList = value => {
  if (value === undefined || value === null || value === '') return undefined;
  const items = Array.isArray(value) ? value : String(value).split(',');
  return items.map(item => String(item).trim()).filter(Boolean);
};

module.exports = { toDateOnly, toDateTime, toList };
