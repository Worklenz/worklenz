'use strict';

/**
 * A consumed invitation makes its member count towards the seat limit, so the owner's plan has to
 * be re-evaluated. The trigger records that in the same transaction as the consumption, so the
 * evaluation is retried if it fails and a concurrent request can see that it is still pending.
 */
exports.up = (pgm) => pgm.sql(`
  CREATE TABLE IF NOT EXISTS seat_reevaluation_requests (
    owner_id     UUID PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT CLOCK_TIMESTAMP()
  );

  CREATE OR REPLACE FUNCTION request_seat_reevaluation() RETURNS TRIGGER
      LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS
  $$
  BEGIN
    INSERT INTO seat_reevaluation_requests (owner_id)
    SELECT t.user_id
    FROM team_members tm
    JOIN teams t ON t.id = tm.team_id
    WHERE tm.id = OLD.team_member_id AND tm.user_id IS NOT NULL
    ON CONFLICT (owner_id) DO UPDATE SET requested_at = CLOCK_TIMESTAMP();
    RETURN OLD;
  END
  $$;

  DROP TRIGGER IF EXISTS email_invitations_request_seat_reevaluation ON email_invitations;
  CREATE TRIGGER email_invitations_request_seat_reevaluation
      AFTER DELETE ON email_invitations
      FOR EACH ROW EXECUTE FUNCTION request_seat_reevaluation();

  DO $$
  BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'worklenz_client') THEN
      GRANT SELECT, DELETE ON seat_reevaluation_requests TO worklenz_client;
    END IF;
  END
  $$;
`);

exports.down = (pgm) => pgm.sql(`
  DROP TRIGGER IF EXISTS email_invitations_request_seat_reevaluation ON email_invitations;
  DROP FUNCTION IF EXISTS request_seat_reevaluation();
  DROP TABLE IF EXISTS seat_reevaluation_requests;
`);
