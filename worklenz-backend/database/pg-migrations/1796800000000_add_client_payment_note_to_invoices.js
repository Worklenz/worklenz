'use strict';

/**
 * What the client writes when they send payment details. It used to replace the invoice's own notes,
 * which are the team's text and print on the invoice.
 */

/** @type {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => pgm.sql(`
  ALTER TABLE client_portal_invoices ADD COLUMN IF NOT EXISTS client_payment_note TEXT;
`);

/**
 * Deletes every client note received so far. To go back to the previous release, roll back the code only:
 * it ignores this column. Copy the notes out first if the column really has to go.
 *
 * @type {import('node-pg-migrate').MigrationBuilder} pgm
 */
exports.down = (pgm) => pgm.sql(`
  ALTER TABLE client_portal_invoices DROP COLUMN IF EXISTS client_payment_note;
`);
