/**
 * SQL condition for the tasks that count towards a project's finances. Completing a
 * sprint archives its done issues (see completeSprintRecord), and their costs must
 * stay in the totals. Other archived tasks are left out.
 */
export const financeTaskScope = (alias: string): string => `(
  ${alias}.archived = FALSE
  OR EXISTS (
    SELECT 1
    FROM task_phase ftp
    INNER JOIN project_phases fpp ON fpp.id = ftp.phase_id AND fpp.sprint_status = 'completed'
    INNER JOIN task_statuses fts ON fts.id = ${alias}.status_id
    INNER JOIN sys_task_status_categories fcat ON fcat.id = fts.category_id AND fcat.is_done IS TRUE
    WHERE ftp.task_id = ${alias}.id
  )
)`;
