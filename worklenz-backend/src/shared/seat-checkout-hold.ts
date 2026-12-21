import db from "../config/db";

/** Longer than the DirectPay request timeout (30s), so a hold outlives the charge it covers. */
const HOLD_TTL_SECONDS = 120;

/**
 * Reserve the seat count of a per-user checkout while its card is charged. Seat checks read the
 * hold (pending_checkout_seats) and cap the limit at it, so an invite that commits during the
 * payment cannot push the active count above the seats the activation will store.
 *
 * Call under the owner's seat lock, after checking the seats cover the active members.
 * Returns the hold id to pass to releaseSeatCheckoutHold.
 */
export async function createSeatCheckoutHold(ownerId: string, seats: number): Promise<string> {
  const result = await db.query(
    `INSERT INTO licensing_seat_checkout_holds (owner_id, seats, expires_at)
     VALUES ($1::UUID, $2::INT, NOW() + make_interval(secs => $3))
     RETURNING id;`,
    [ownerId, seats, HOLD_TTL_SECONDS],
  );
  return result.rows[0].id;
}

/** Drop a hold once its checkout has been activated or has failed. Expired holds are removed too. */
export async function releaseSeatCheckoutHold(holdId: string, ownerId: string): Promise<void> {
  await db.query(
    `DELETE FROM licensing_seat_checkout_holds
      WHERE id = $1::UUID OR (owner_id = $2::UUID AND expires_at <= NOW());`,
    [holdId, ownerId],
  );
}
