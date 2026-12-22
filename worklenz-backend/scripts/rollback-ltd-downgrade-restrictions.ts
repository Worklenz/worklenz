import db from "../src/config/db";
import { RESTRICTED_BY_RELEASE_TAG } from "../src/services/plan-downgrade-service";

/**
 * Release 3 rollback script to clear `is_read_only` restrictions applied by a given release tag.
 *
 * Usage:
 *   npx ts-node scripts/rollback-ltd-downgrade-restrictions.ts --dry-run
 *   npx ts-node scripts/rollback-ltd-downgrade-restrictions.ts --apply
 *   npx ts-node scripts/rollback-ltd-downgrade-restrictions.ts --apply --tag=ltd_upgrade_v2
 */

interface CliOptions {
  apply: boolean;
  tag: string;
}

export function parseRollbackArgs(argv: string[]): CliOptions {
  const apply = argv.includes("--apply");
  const tagArg = argv.find((a) => a.startsWith("--tag="));
  const tag = tagArg ? tagArg.slice("--tag=".length).trim() : RESTRICTED_BY_RELEASE_TAG;
  return { apply, tag: tag || RESTRICTED_BY_RELEASE_TAG };
}

export async function rollbackDowngradeRestrictions(options: CliOptions): Promise<number> {
  if (!options.apply) {
    const preview = await db.query<{ count: number }>(
      `SELECT COUNT(*)::INT AS count
       FROM team_members
       WHERE is_read_only IS TRUE
         AND restricted_by_release = $1`,
      [options.tag]
    );
    const count = preview.rows[0]?.count ?? 0;
    console.log(`[dry-run] Would restore ${count} team_members row(s) with restricted_by_release='${options.tag}'.`);
    return count;
  }

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE team_members
       SET is_read_only = FALSE,
           restricted_by_release = NULL,
           restricted_at = NULL
       WHERE is_read_only IS TRUE
         AND restricted_by_release = $1
       RETURNING id`,
      [options.tag]
    );
    await client.query("COMMIT");
    console.log(`[apply] Restored ${result.rows.length} team_members row(s) with restricted_by_release='${options.tag}'.`);
    return result.rows.length;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

if (require.main === module) {
  const opts = parseRollbackArgs(process.argv.slice(2));
  rollbackDowngradeRestrictions(opts)
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("Rollback failed:", err);
      process.exit(1);
    });
}
