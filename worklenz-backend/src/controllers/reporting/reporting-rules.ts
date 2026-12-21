/**
 * The agreed rules for what every report counts. Change them here, not per screen.
 *
 * - All logged time counts: archived tasks and deactivated members included.
 * - A task with no billable flag is non-billable.
 * - Archived projects count unless the viewer explicitly opts out, so two admins
 *   with the same filters see the same totals.
 */

/** Only an explicit `false` hides the viewer's archived projects. */
export function includeArchivedProjects(value: unknown): boolean {
  return value !== false && value !== "false";
}

export function billableClause(
  selected: { billable?: boolean; nonBillable?: boolean } | undefined,
  alias = "tasks"
): string {
  const { billable, nonBillable } = selected ?? { billable: true, nonBillable: true };
  if (billable && !nonBillable) return ` AND ${alias}.billable IS TRUE`;
  if (nonBillable && !billable) return ` AND ${alias}.billable IS NOT TRUE`;
  return "";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A quoted UUID literal for clauses that cannot bind a parameter; anything else is refused. */
export function uuidLiteral(value: unknown): string {
  if (typeof value !== "string" || !UUID_RE.test(value)) throw new Error("Invalid identifier");
  return `'${value}'`;
}

/** Numbers the placeholders of a query whose clauses are built in separate helpers. */
export class SqlParams {
  public readonly values: unknown[];

  constructor(initial: unknown[] = []) {
    this.values = [...initial];
  }

  public add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}
