"use strict";

// NULL uses the automatic newest-member-first rule. An empty array is an explicit selection.
exports.up = pgm => pgm.sql("ALTER TABLE organizations ADD COLUMN downgrade_retained_emails TEXT[]");
exports.down = pgm => pgm.sql("ALTER TABLE organizations DROP COLUMN downgrade_retained_emails");
