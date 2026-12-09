'use strict';

/**
 * Seats reserved by a per-user DirectPay checkout while its card is being charged. Seat checks
 * cap the member limit at the held seats, so invites made during the payment cannot leave the
 * activated seat limit below the active member count. Rows live for minutes and are deleted
 * when the checkout finishes.
 */
exports.up = (pgm) => pgm.sql(`
  CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

  CREATE TABLE IF NOT EXISTS licensing_seat_checkout_holds (
    id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    owner_id   UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    seats      INTEGER NOT NULL CHECK (seats > 0),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS licensing_seat_checkout_holds_owner_expires_idx
    ON licensing_seat_checkout_holds (owner_id, expires_at);
`);

exports.down = (pgm) => pgm.sql(`
  DROP TABLE IF EXISTS licensing_seat_checkout_holds;
`);
