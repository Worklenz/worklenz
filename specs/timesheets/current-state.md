# Timesheet approvals: current state of the code

Read-only investigation. Sections below are filled in as each area is traced.

## Sources read

Spec files were copied into `specs/timesheets/` on 2026-12-22. The first copy of `demo.html` was the old version (734 lines, no `subState()`); it was replaced with the current one and re-checked (761 lines, `subState()` and `rejectedWeeks()` both present).

| File (repo path) | Length | Read in full |
| --- | --- | --- |
| `specs/timesheets/Timesheet approvals PRD.md` | 316 lines, 30,697 chars | yes |
| `specs/timesheets/Timesheet approvals build tasks.md` | 67 lines, 7,273 chars | yes |
| `specs/timesheets/BRD - Worklenz.pdf` | 19 pages, 2,236,887 bytes | yes |
| `specs/timesheets/demo.html` (CSS skipped, whole `<script>` read) | 761 lines, 70,965 chars | yes |
| `AGENTS.md` | 693 lines, 25,713 chars | yes |
| `DESIGN.md` | 132 lines, 5,423 chars | yes |

Old mockups file ignored as instructed. No CLAUDE.md exists in the repo.

## Spec summary

1. One timesheet per person per organization per week, however many teams they belong to; weeks run Saturday to Friday in the org timezone.
2. "My Timesheet" in the Home sidebar (non-guests) shows a weekly grid (tasks by project x days), a Leave row, daily and week totals, and Required / Reported / Available cards.
3. Required = weekly target (default 40, member override) minus 8h per public holiday on a working day; holidays are not a grid row.
4. Reported = task time logs across all teams plus leave from the time-off calendar (shown in the Leave row, counted once per day).
5. Submit is allowed when reported <= required and blocked only when reported > required; "Strict submit" stays as an org setting, off by default, and when on allows only exactly the required hours; approvers see short weeks clearly.
6. Status lifecycle: Open, Submitted, Approved, Rejected; member can recall until decided; Submitted and Approved weeks are locked (write guard, 409 `TIMESHEET_LOCKED`).
7. Rejected weeks show approver, time and reason at the top, unlock, the button reads "Resubmit", and the My week tab shows a count of rejected weeks.
8. Team Leads (`reports_to_member_id`) are mandatory approvers, plus up to N optional approvers; first decision wins; fallback to owners and admins; reject needs a reason.
9. Deadlines (submit Fri 23:59, approve Mon 23:59), reminder emails (members, approver digest), 3-week back/forward windows, event log, and an org toggle "reports count approved time only".
10. Business plan only (no Pro add-on), gated by `timesheet_approvals` in the entitlement registry; all client rules are org settings, not a fork.

## Demo behaviour

What `specs/timesheets/demo.html` implements (sample data, nothing saved):

1. `nums()`: required = weekly target minus one day's hours (target/5) per holiday on a Mon-Fri day (40 - 8 = 32); reported = logged + leave; available = required - reported. Holidays are a column-header tag, not a row.
2. `subState()`: blocked when reported > required ("N hrs over R · remove them to submit"); blocked when reported is 0 and required > 0 ("Log some time first"); allowed when 0 < reported <= required, with hint "X of Y hrs · you can submit" while short. Matches decision 3.
3. Strict submit setting: off by default; when on it also blocks any short week ("N hrs missing"), so only exactly the required hours submit. Over-required is blocked either way.
4. Submit/Resubmit modal: shows "N hrs short of R required" warning and "Note for your approver" when short; on a rejected week shows the title "Resubmit timesheet" and the approver's earlier reason. The note stays optional.
5. Queue: amber Available plus "Submitted short" under it for any non-open week with available > 0. Drawer: "Submitted N hrs short of R" banner with the member's note (or "No note was added") on Submitted weeks, and "Resubmitted after a rejection" with the earlier reason.
6. Rejected week (member): card with approver avatar, name, time, reason in a quote, two steps, and a "Fix entries" button that focuses the first cell; the week unlocks and the button reads "Resubmit".
7. Other rejected weeks inside the back window show a "N rejected weeks need your attention" strip with Open buttons; My week tab has a red count; switching user toasts the count.
8. Submitted = read-only with Recall; Approved = locked; future weeks allow planned leave only. Leave is its own row and counts as reported.
9. First decision wins on Approve ("Already decided by X"); approved weeks can still be rejected; reopen needs a reason (admin any age, others within the back window).
10. Approvers: Team Lead mandatory, admin fallback, optional approvers capped by `maxOpt` (3), no self-approval; Approvals tab only for people with assigned members. Bulk approve and bulk remind, no bulk reject; reject needs a reason.
11. Reminders: once per member per week (`S.reminded`, never resets in the demo); Fri 23:59 and Mon 23:59 simulators; emails off = in-app only.
12. Reports tab: with approved-only on, only Approved weeks count and pending hours show separately.
13. Settings page lists every rule; week start is fixed to Saturday.

**Still not matching the decisions or the PRD:**
- Decision 7 (Business only): no plan gating or upgrade preview in the demo (FE-8).
- Admins are exempt in the demo (no My week tab); the PRD lets owners and admins submit their own week unless exempt.
- `lock` and `weekStart` settings are displayed but have no effect.
- Stale-decision guard exists only on Approve; Reject can overwrite a week another approver already decided.
- Bulk approve has no warning for short weeks.
- Reports ignore the 3-week exclusion (FR 3.2.21); the bar uses a fixed 40 hrs.
- Daily limit is 24 hrs only; no backdate or project date rules.

## Demo vs build

The demo is a reference for screens and behaviour only. Where it differs from the rules below, the build follows these rules:

1. **Plan gating:** `timesheet_approvals` is Business only. On Pro, Approvals, Approvers and Settings show a locked preview with an upgrade prompt (FE-8).
2. **Owners and admins** fill in and submit their own week unless marked exempt. Their week goes to the fallback approver. If they are the only owner/admin, it is auto-approved and marked so.
3. **Settings:** `weekStart` and `lock` are real settings and must work. Week start is Saturday for the client, Monday by default.
4. **Stale decisions:** approve, reject and reopen all check the timesheet `version`. A decision against an old version returns 409 and shows who decided first.
5. **Bulk approve:** if any selected week is short, a confirmation lists those weeks before approving.
6. **Reports:** FR 3.2.21 applies. Weeks not approved within the back window drop out, and the bars use each person's required hours, not a fixed 40.
7. **Time entry:** grid cells save through the existing time-log APIs, so daily limit, backdate, project date and the new week-lock rules all apply.

## Project rules

From AGENTS.md and DESIGN.md (both apply to the frontend work; DB rules to BE-1):

1. i18next for every user-facing string, and every `t()` call includes `defaultValue`; group keys by feature namespace in `public/locales/en/`.
2. Light and dark theme must both work; use Ant Design tokens (`theme.useToken()`), no one-off hex colors; radii 6 (controls) / 8 (cards, tables).
3. Ant Design components first (`Form`, `Table`, `Flex`, `Space`); Tailwind utilities for spacing; reuse existing patterns before adding new ones.
4. TypeScript strict, no `any`, interfaces over types, named exports (no default), functional components, Redux Toolkit / RTK Query for server state.
5. Every async screen needs loading, empty and error states (error states with a recovery action).
6. Responsive on desktop, tablet and mobile; icon-only buttons need accessible labels; keyboard navigation and visible focus.
7. One primary action per section/modal; destructive actions (reject, reopen) need confirmation.
8. Migrations: PKs are UUID with `uuid_generate_v4()`, reversible, indexed for the query (e.g. `timesheets (organization_id, week_start, status)`), transactions for multi-table writes.
9. Backend: controllers in MVC, validate all input, check authorization on every route, prepared statements; `/api/v1` routes get CSRF + session automatically.
10. Time-range forms must show explicit start date, end date, start time and end time (DESIGN.md section 5, overnight sessions).
11. Tests required ("Never skip testing"): React Testing Library with a11y checks for components, integration tests for API endpoints and protected routes.
12. Never break existing API contracts: the write guard and approved-only filter must stay backward compatible when the feature is off.
13. Run `graphify update .` after code changes (repo CLAUDE.md rule, not AGENTS.md).
14. Roles in timesheet code are always checked by role name (Owner, Admin, Team Lead, Member). Never use `is_admin`, `session.is_admin` or `roles.admin_role`: they are TRUE for Team Leads too.
15. Frontend `tsc` must run with `NODE_OPTIONS=--max-old-space-size=8192`. Without it the run can run out of memory: a run with no error output and no exit code is not a pass.

## Time logging

Traced on branch `2623-spec-timesheet-approvals`. Paths are from the repo root. Backend root is `worklenz-backend/src/`, frontend root is `worklenz-frontend/src/`. Line numbers are as of this trace.

### 1. Backend write paths into `task_work_log`

All HTTP routes are in `routes/apis/task-work-log-api-router.ts`, mounted at `/api/v1/task-time-log` (`routes/apis/index.ts:128`). Controller: `controllers/task-work-log-controller.ts`, class `TaskWorklogController`. There is no entitlement gate on the router (see section 6).

| Action | Route | Controller function | Checks that run |
| --- | --- | --- | --- |
| Create (one or many entries) | `POST /` | `create` (:203) | Route: `taskTimeLogValidator` (`middlewares/validators/task-time-log-validator.ts`: `getProjectStartDateViolation`, then `getBackdateViolation`, per entry when `entries[]` is sent), `verifyTaskAccess('body','id')`. Controller: `checkDailyTimeLimit` inside a transaction, then `INSERT` (:268), then `logTimeLogActivity`. Author is always `req.user.id`. |
| Update (task drawer) | `PUT /:id` | `update` (:407) | Route: `taskTimeLogValidator`, `idParamValidator`, `verifyTaskAccessViaWorkLog`. Controller: `resolveTaskWorkLogManageAccess` (`shared/task-work-log-access.ts`: log owner, team Owner/Admin, or Project Manager of the project), row lock `SELECT ... FOR UPDATE` (:436), move check `resolveTimeLogMoveDestinationAccess` when `new_task_id` is sent, `checkDailyTimeLimit` for the log owner (`access.user_id`), then `UPDATE` (:519). |
| Delete (task drawer) | `DELETE /:id?task=` | `deleteById` (:592) | `verifyTaskAccessViaWorkLog`, `resolveTaskWorkLogManageAccess`, task query param must match the log's task, then `DELETE` (:619). No transaction, no date read. |
| Update (Time Entries page) | `PUT /entries/:id` | `updateTimeEntry` (:650) | `verifyNonGuestTimeEntriesAccess`, `timeEntryUpdateValidator` (project start date, then backdate), `verifyTaskAccessViaWorkLog`. Controller: `timeLogModifiableByUser` (own log, or owner/admin for any log in their team), `FOR UPDATE`, `checkDailyTimeLimit` for the log owner, then `UPDATE` (:719). No task move here. |
| Delete (Time Entries page) | `DELETE /entries/:id?task=` | `deleteTimeEntry` (:761) | `verifyNonGuestTimeEntriesAccess`, `verifyTaskAccessViaWorkLog`, `timeLogModifiableByUser`, then `DELETE` (:767). |
| Split overnight | `POST /entries/:id/split` | `splitTimeEntry` (:817) | `verifyNonGuestTimeEntriesAccess`, `verifyTaskAccessViaWorkLog`, `timeEntrySplitValidator` (project start date and backdate on both segments), `timeLogModifiableByUser`, `FOR UPDATE`, `checkDailyTimeLimit` with both segments, then `UPDATE` segment 1 (:911) and `INSERT` segment 2 (:926) with the original `user_id`. |

Other writers outside the controller:
- **Timer stop:** `socket.io/commands/on_task_timer_stop` (`on-task-timer-stop.ts:138`), `INSERT`. See section 3.
- **Jira import:** `services/imports/commit-helpers.ts`, `importTaskWorklogs` (:142), `INSERT` with `logged_by_timer = FALSE`. It runs `canWriteDailyTime` and silently skips entries over the limit. It does not run the backdate or project-start rules.
- **Cascade deletes:** `task_work_log.task_id` and `.user_id` are `ON DELETE CASCADE` (`database/sql/1_tables.sql:1588` and `:1875`). Deleting a task, project or user removes its logs with no checks.

What each check does:
- `getBackdateViolation` (`shared/timelog-backdate-restriction.ts:78`): org setting `organizations.timelog_backdate_limit_days`, default 0 (unlimited). Compares calendar days in the user's timezone. An edit that keeps the same day is exempt. It fails open on any error.
- `getProjectStartDateViolation` (`shared/timelog-project-date-restriction.ts:27`): rejects dates before `projects.start_date`. There is no project end-date rule. It fails open on error.
- `checkDailyTimeLimit` (`services/daily-time-limit.service.ts:23`): 24 h per local day per user, summed across the whole organization (it joins `teams.organization_id`). It returns early as allowed when `organizations.enforce_daily_time_limit` is false. Takes `pg_advisory_xact_lock` per org and user.

### 2. How a log is dated

There is no separate date column. The table (`database/sql/1_tables.sql:1494`) has `time_spent NUMERIC` (seconds), `description`, `logged_by_timer`, `task_id`, `user_id`, `created_at TIMESTAMPTZ`, `updated_at`. `created_at` is the start instant of the entry. The client sends it as `formatted_start` (an ISO string) and the server stores it as-is:

```ts
// create, task-work-log-controller.ts:268
INSERT INTO task_work_log (time_spent, description, task_id, user_id, created_at)
VALUES ($1, $2, $3, $4, $5)   // $5 = entry.formatted_start
```

The calendar day is derived at read time in the user's timezone (`users.timezone_id` to `timezones.name` or `utc_offset`):

```ts
// services/daily-time-limit.service.ts:23 and shared/daily-time-limit.ts:allocateDailyTime
const start = moment.tz(entry.start, timezone);
totals.set(start.format("YYYY-MM-DD"), entry.seconds);          // manual entry: one day
// timer sessions are spread over local midnights in a while loop
```
```sql
-- controllers/task-work-log-controller.ts:119 (buildUserTimezoneDateCondition)
COALESCE((SELECT tz.utc_offset FROM users u_tz LEFT JOIN timezones tz ON tz.id = u_tz.timezone_id
          WHERE u_tz.id = $n), INTERVAL '0')
-- "this_week": twl.created_at >= date_trunc('week', now() AT TIME ZONE 'UTC' + tz_offset) - tz_offset
```

Consequences for a week-lock:
- The "week" of a log is `created_at` converted to the author's timezone, then bucketed. Two different people in one org can have different timezones, so lock checks must use the author's timezone, not the actor's.
- Existing week math uses `date_trunc('week', ...)`, which starts on Monday. Weeks that start on Saturday need a new helper.
- Overnight manual ranges are split by the browser, not the server: `utils/timeUtils.ts:computeTimeRangeSplits` (:95) cuts at the first local midnight of the browser and sends two entries. The server dates them by the user's saved timezone. If the browser and the saved timezone differ, the day boundary can disagree.
- There is no per-entry billable flag. `billable` is a task column (`t.billable`, used in `getMyWeeklyBreakdown` and the Time Entries list). The PRD's "billable" in the cell panel and bulk entry has nothing to save to unless a column is added.

### 3. Live timers

- **Start:** socket event `TASK_TIMER_START` handled by `socket.io/commands/on-task-timer-start.ts:on_task_timer_start`. It rejects only when the project's `start_date` is in the future (emits `timer-error`). It then upserts `task_timers (task_id, user_id, start_time = CURRENT_TIMESTAMP)`. One timer row per user and task. No week, backdate or daily-limit check.
- **Stop:** `TASK_TIMER_STOP` handled by `on_task_timer_stop` (`on-task-timer-stop.ts`). In one transaction it locks the timer row, computes `time_spent` as whole seconds between now and `start_time`, runs `checkDailyTimeLimit` with `isTimedSession: true`, inserts one row and deletes the timer:
  ```ts
  INSERT INTO task_work_log (time_spent, task_id, user_id, logged_by_timer, created_at)
  VALUES ($1, $2, $3, TRUE, $4);   // $4 = timerRow.start_time
  ```
  The stop does not run `getBackdateViolation` or `getProjectStartDateViolation`.
- **Over the daily limit:** the transaction rolls back, the timer is kept, and the client gets `over_limit`, `elapsed_seconds`, `remaining_seconds`. The UI then offers "log the remaining time" (re-emits stop with `override_seconds`) or "discard" (`discard: true`). Handlers: `hooks/useTaskTimer.ts:130`, `features/navbar/timers/NavbarTimer.tsx:137`. The server accepts any positive `override_seconds` from the client without capping it to the elapsed time.
- **Across midnight or Friday to Saturday:** the timer becomes one row dated at its start. Example: started Fri 22:00, stopped Sat 02:00 gives one row of 4 h with `created_at` on Friday. Only the daily-limit check spreads the hours over both days. Any report or week bucket using `created_at` puts all 4 h in the Friday week. A timer left running over a week boundary, or while that week is submitted or approved, will write into the earlier week on stop.
- `GET /running-timers` (`getAllRunningTimers` :1117) lists a user's active timers.

### 4. Frontend screens where time is entered

All HTTP calls go through `api/tasks/task-time-logs.api.service.ts` (`taskTimeLogsApiService`: `create`, `update`, `delete`, `updateEntry`, `deleteEntry`, `splitEntry`). Timers use the socket (`useSocket` from `socket/socketContext`). No Redux slice stores time logs for these forms. Components hold local state, and the task drawer uses `features/task-drawer/task-drawer.slice.ts` (`timeLogEditing`, tab `timeLog`) and the task slices for `timeTracking.activeTimer`.

| Screen | Component file | API / slice | Fields |
| --- | --- | --- | --- |
| Task drawer, Time log tab (add and edit) | `components/task-drawer/shared/time-log/time-log-form.tsx` (`TimeLogForm`), hosted by `TaskDrawerTimeLog.tsx` and `task-drawer.tsx:305`; list in `time-log-list.tsx` and `time-log-item.tsx` | `create`, `update`, `delete`, `splitEntry`; `task-drawer.slice.ts` | Segmented mode: Duration (date, hours, minutes) or Time range (date, start time, end time); description. No billable field. Edit can reassign to another task. In `onFinish` an overnight range becomes two requests. |
| Home "Log time" page (route `home/log-time`, `app/routes/main-routes.tsx:393`) | `pages/home/home-log-time/HomeLogTime.tsx` (`handleSubmit` :526) | `create`, `getRecentTimeLogs`, `getMySummary`, `getMyWeeklyBreakdown`; `taskPrioritySlice` | Project, task, input mode (Duration or Time Range), date, hours and minutes or start and end time, notes (sent as `description`). Duration entries use the current clock time on the chosen date as `formatted_start`. Shows project-start-date warning client side. |
| Log time modal (quick action, navbar timer, Time Entries page) | `components/time-entries/LogTimeModal.tsx`, opened from `features/navbar/quick-actions/QuickActionButton.tsx:277`, `features/navbar/timers/TimerButton.tsx:789`, `pages/time-entries/TimeEntriesPage.tsx:795` | `create` | Project, task, input mode, date, hours/minutes or start/end time, description. No billable field. |
| Time Entries page (route `projects/time-entries`, `main-routes.tsx:454`) | `pages/time-entries/TimeEntriesPage.tsx`, `components/time-entries/EditTimeEntryModal.tsx` (reuses `TimeLogForm` with `asTimeEntry`), `TimeEntriesLogTable.tsx` and `TimeEntriesGroupedList.tsx` (both call `deleteEntry`) | `updateEntry`, `deleteEntry`, `splitEntry`, `getMyTimeLogEntries`, `getMyGroupedEntries` | Same form as the drawer. Owners and admins can edit other members' logs. |
| Timers | `components/taskListCommon/task-timer/task-timer.tsx` with `hooks/useTaskTimer.ts` and `useTaskTimerWithConflictCheck.ts`; navbar `features/navbar/timers/NavbarTimer.tsx` and `TimerButton.tsx`; init in `hooks/useTimerInitialization.ts` | Socket `TASK_TIMER_START` and `TASK_TIMER_STOP`; `tasks.slice` (`updateTaskTimeTracking`) and `task-management.slice` (`updateTask`) | No fields: start, stop, discard, "log remaining". |
| Jira import | Backend only: `services/imports/commit-helpers.ts` | n/a | Description is prefixed "Imported from Jira by ...". |

The Time Entries page and reports read time logs but do not write, except through the forms above. Guests are blocked from the Time Entries routes by `verifyNonGuestTimeEntriesAccess`.

### 5. Existing weekly views

There is no grid of one person's time by task and day anywhere today.
- `GET /task-time-log/my-weekly-breakdown` (`getMyWeeklyBreakdown`, `task-work-log-controller.ts:1368`): Monday to Sunday of the current week in the user's timezone, billable and non-billable seconds per day, zero-filled to 7 rows. Used by the weekly chart in `pages/home/home-log-time/HomeLogTime.tsx` (:268). Only `created_at >= CURRENT_DATE - 8 days` is read, so it cannot show earlier weeks.
- `getMySummary` (:1265): today and this-week totals.
- Time Entries page lists (`getMyTimeLogEntries` :1584, `getMyGroupedEntries` :1819) with date filters (`today`, `yesterday`, `this_week`, `last_week`, `custom`) built by `buildUserTimezoneDateCondition`. These are lists, not a day-by-task grid.
- Report screens (members time-logs tab `features/reporting/membersReports/.../members-reports-time-logs-tab.tsx`, `controllers/reporting/time-logs-query-builder.ts`) were not traced here.

### 6. Plan gating

- `worklenz-backend/src/shared/entitlements/feature-registry.ts:73-74`: `live_timer: pro()` and `time_logging: pro()`, neither with `alwaysEnforce`.
- Nothing references either key. A search of `worklenz-backend/src`, `worklenz-frontend/src` and `shared` finds only the two registry lines. `/task-time-log` has no `requireFeature`, the socket timer handlers have no check, and the forms have no plan check. Time logging and timers are open to every plan today, even though the registry says Pro.
- How other features are gated, to copy for `timesheet_approvals`: `requireFeature(key)` and `requireAnyFeature([...])` middleware in `shared/entitlements/gates.ts`, used as `scheduleApiRouter.use(requireAnyFeature(PLANNER_FEATURES))` in `routes/apis/gannt-apis/schedule-api-router.ts:17`. `canUseFeature(subscriptionData, feature)` decides from the registry when `ENTITLEMENTS_ENFORCE=on` or the feature has `alwaysEnforce: true`; otherwise `legacyAllows` returns true for anything below Business.
- Frontend gating examples: `pages/schedule/PlannerLayout.tsx` (locked preview for non-Business), `pages/projects/project-view-1/docs/project-view-docs.tsx`, `pages/reporting/analytics/AllReportsPage.tsx`.
- For the build: `timesheet_approvals: business({ alwaysEnforce: true })` so it is enforced without turning on `ENTITLEMENTS_ENFORCE`. Gating time entry itself on `time_logging` would be a behaviour change for Free users.

### Places a week-lock check must go

Check the week of the log's author (their timezone). For updates, check both the old and the new `created_at`. Run it inside the existing transaction, after the row lock, so a submit cannot slip in between check and write.

- `worklenz-backend/src/controllers/task-work-log-controller.ts` `create` (:203): every entry's `formatted_start`, author `req.user.id`, before the `INSERT` at :268.
- same file, `update` (:407): old `created_at` (add to the `FOR UPDATE` select at :437) and new `formatted_start`, author `access.user_id`, before the `UPDATE` at :519.
- same file, `deleteById` (:592): read `created_at` and `user_id` first, then check before the `DELETE` at :619. It currently has no transaction.
- same file, `updateTimeEntry` (:650): old and new date, author `originalLog.user_id`, before :719.
- same file, `deleteTimeEntry` (:761): read `created_at` and `user_id` first, then check before :767.
- same file, `splitTimeEntry` (:817): original date and both segment dates, author `originalUserId`, before :911.
- `worklenz-backend/src/socket.io/commands/on-task-timer-stop.ts` `on_task_timer_stop`: date `timerRow.start_time` (and the stop time if the PRD's "next open day" rule is kept), before the `INSERT` at :138. Needs a new socket response like the existing `over_limit` branch.
- `worklenz-backend/src/socket.io/commands/on-task-timer-start.ts` `on_task_timer_start`: optional, refuse starting a timer while the current week is locked.
- `worklenz-backend/src/services/imports/commit-helpers.ts` `importTaskWorklogs` (:142): skip or refuse entries dated in a locked week, as it already does for the daily limit.
- Task, project and user deletes that cascade (`database/sql/1_tables.sql:1588`, `:1875`): deleting a task or removing a member erases logged time in a Submitted or Approved week. The delete controllers (`controllers/tasks-controller-v2.ts`, `controllers/projects/projects-manage-controller.ts`, team member removal) were not traced; each needs a decision to block or allow.
- `worklenz-backend/src/middlewares/validators/task-time-log-validator.ts`, `time-entry-update-validator.ts`, `time-entry-split-validator.ts`: a lock check can also go beside the backdate check for a fast 409, but it cannot replace the in-transaction check because these run before the row is locked.
- New: the lock helper (`assertWeekEditable`) must not depend on `checkDailyTimeLimit`, which returns early when the org has not enabled the daily limit.
- Frontend (show the 409 instead of a generic error): `components/task-drawer/shared/time-log/time-log-form.tsx` `onFinish` (catch at the end), `components/time-entries/LogTimeModal.tsx` `handleSubmit`, `pages/home/home-log-time/HomeLogTime.tsx` `handleSubmit`, delete handlers in `components/task-drawer/shared/time-log/time-log-item.tsx` (:77), `components/time-entries/TimeEntriesGroupedList.tsx` (:309) and `components/time-entries/TimeEntriesLogTable.tsx` (:219), and the stop handlers in `hooks/useTaskTimer.ts` (:130 area) and `features/navbar/timers/NavbarTimer.tsx` (:137 area).

### Decisions after Prompt 1
1. **Timezone and week helper:** a time entry's day and week come from the **author's timezone** (`users.timezone_id`). One shared Saturday-to-Friday week helper (driven by `week_start_day`) is used by every check. No per-query `date_trunc('week')`.
2. **No per-entry billable.** Billable stays a task column. The timesheet does not add a billable split per log.
3. **Timers:** a timer is locked by its **start date**. A timer cannot start in a locked week. Submit is blocked while a timer is running in that week. When a timer stops into a locked week the server returns 409 with a "save to today" option.
4. **Timer-stop bugs** (the stop path skips the backdate and project-date checks, accepts any positive `override_seconds`, and keeps the entry when over the daily limit) are a **separate ticket**, not part of this feature.
5. **Jira import** (`importTaskWorklogs`) skips entries that fall in a locked week.
6. **Cascade deletes are allowed** (task or user deleted). Each one writes a `logs_deleted` event so the loss is visible in the timesheet history.
7. **Only `timesheet_approvals` is gated** (Business). `time_logging` and `live_timer` stay as they are.

## Hours and leave

Findings are from the repo as it is today. Paths are under `worklenz-backend/` unless stated. Graphify only returned migration files for these queries, so each finding was confirmed by opening the file.

### 1. `working_hours` and `organization_working_days`
- Two hour columns exist on `organizations`:
  - `working_hours DOUBLE PRECISION NOT NULL DEFAULT 8` (`database/sql/1_tables.sql` ~643). The only reader is `controllers/team-lead-reports-controller.ts:121,135`. Nothing in the UI writes it.
  - `hours_per_day NUMERIC(4,2) DEFAULT 8.0` (migration `1735689500000_baseline_gap_licensing_and_custom_columns.js:733`). This is the live one. `controllers/schedule-v2/schedule-controller.ts` `updateSettings` writes it (1 to 24) and `getSettings` returns it as `workingHours`. Both capacity functions read it.
- `organization_working_days` (`1_tables.sql:2475`): `organization_id` (unique, upserted with `ON CONFLICT`), `monday..sunday BOOLEAN`. Defaults are Mon to Fri true, Sat and Sun false.
- Readers: `schedule-controller.ts` (:51, :80, :147 upsert, :221, :297, :548), `workload-controller.ts`, `workload-gannt-controller.ts:259`, `finance-reports-controller.ts:585`, `team-lead-reports-controller.ts:126`, `reporting-capacity.ts:95`, `utilization.service.ts:219`, `time-off-resolution.service.ts:99`.
- UI: Admin Center utilization settings (`worklenz-frontend/src/components/admin-center/overview/utilization-thresholds/`), over the schedule v2 settings routes.
- The weekly target per person is `hours_per_day × working days`. There is **no per-member target** and no stored "40". With Saturday to Friday and a Mon to Fri working week, 5 × 8 = 40.
- The org is found with `SELECT id FROM organizations WHERE user_id = req.user.owner_id`. An org is keyed by its owner user.

### 2. Holiday calendar
- Tables (migration `1738195200000_add_holiday_calendar.js`, plus `1789992000000_add_organization_holidays_is_auto_synced.js`):
  - `holiday_types`: Public, Company, Personal and Religious Holiday.
  - `organization_holidays(id, organization_id, holiday_type_id, name, description, date DATE, is_recurring, is_auto_synced, …)` with **UNIQUE `(organization_id, date)`**.
  - `country_holidays(country_code, name, description, date, is_recurring)`.
  - `organization_holiday_settings(organization_id, country_code, state_code, auto_sync_holidays)`.
- One holiday is one row for one date, whole day, with no hours. A recurring holiday matches on month and day. `holiday_type_id` is not used to decide whether it counts, so a "Company Holiday" reduces hours the same as a "Public Holiday". The spec says public holidays only. See the gaps.
- API: `routes/apis/holiday-api-router.ts` at `/holidays`. `GET /organization` and `GET /calendar` are open to members. Create, update and delete are owner or admin only. `POST /import` (`importCountryHolidays`) copies `country_holidays` rows into the org with `is_auto_synced = TRUE` and `ON CONFLICT DO NOTHING`. Auto-sync settings are in `controllers/admin-center/admin-center-holidays-controller.ts`.
- UI: Admin Center settings page (`worklenz-frontend/src/pages/admin-center/settings/settings.tsx`) renders `components/admin-center/overview/holiday-calendar/HolidayCalendar.tsx`. API client is `api/holiday/holiday.api.service.ts`. Note the page is in **Admin Center settings**, not the general Settings area.

### 3. `member_time_off`
- Columns: `team_member_id` (FK to `team_members`, cascade), `organization_id`, `start_date` and `end_date` (TIMESTAMPTZ, range, end >= start), `reason`, `created_by`, `is_full_day` (default true), `hours_off NUMERIC(4,2)`, `timezone`, `type` (vacation/sick/personal/other). Migrations `1735689600000`, `1789560000000_add_partial_time_off_and_capacity_v2.js` and `1796700000000_time_off_approval.js`.
- Leave has its own approval: `status` is pending, approved, rejected or cancelled (default approved), plus `requested_by`, `decided_by`, `decided_at`, `decision_note`. **Only approved leave reduces capacity** (`1796700001000_capacity_approved_only.js`).
- **Per team, not per org.** The row hangs off one `team_member_id`, and `organization_id` is a copy. A person in two teams who books the same days in both has **two rows**. Nothing de-duplicates them, and the overlap check (`findOverlap`, `time-off-controller.ts`) is per `team_member_id` only.
- Full days or hours: both. Full day counts as `hours_per_day`. Partial counts as `LEAST(hours_off, hours_per_day)`. Multi-day ranges count per day.
- Who can create it (`createTimeOff`, `controllers/schedule-v2/time-off-controller.ts:354`): the target member themself, or an owner or admin for anyone in the org (`canAccessTargetMember`). **A member can add future leave for themself.** Status becomes `approved` if the caller is an owner or admin, otherwise `pending` and admins are notified. There is an hourly rate limit and an overlap check against pending and approved rows. The acting team member comes from the session team (`req.user.team_id`).
- Routes: `routes/apis/gannt-apis/schedule-api-v2-router.ts` under `/time-off` (list, summary, create, update, cancel, approve, reject, resolve, conflicts, pending-count, affected-tasks, cancel-preview, delete for owner or admin).
- UI: `worklenz-frontend/src/components/schedule/task-timeline/TimeOffCalendar.tsx` (create, delete). Pills show in `components/calendars/homeCalendar/HomeCalendar.tsx`. API: `api/schedule/schedule.api.service.ts` and `scheduleApi.ts`.

### 4. Capacity function
- Latest definitions: `database/pg-migrations/1796700001000_capacity_approved_only.js`.
  - `calculate_member_capacity(p_team_member_id UUID, p_start_date DATE, p_end_date DATE)`
  - `calculate_member_capacity_scoped(..., p_project_ids UUID[])`
- Returns one row per date: `date, base_hours, holiday_hours, time_off_hours, effective_working_hours, working_hours, allocated_hours, available_hours, utilization_percent, is_time_off, is_holiday, is_weekend, is_full_day_time_off, time_off_type, status, projects`.
- Per day: `base_hours = hours_per_day` on a working day. `holiday_hours = hours_per_day` on a working-day holiday. `time_off_hours` counts only on working days that are not holidays, summed over that team member's approved rows. `effective = GREATEST(base − holiday − time_off, 0)`.
- It takes a `team_member_id`, so it is per team. It can be called for any date range, so one member and one week works. The org comes from the member's team.
- Callers: `controllers/schedule-v2/capacity-controller.ts` (:59, :237, :316), `workload-controller.ts:394`, `services/time-off-resolution.service.ts:303`. `shared/task-hours.ts:83` has a TypeScript copy of the holiday rule.
- It subtracts leave from capacity. The timesheet needs the opposite: leave counts as reported time and does not reduce required time.

### 5. Timezones
- User: `users.timezone_id` to `timezones(id, name, abbrev, utc_offset)` (`1_tables.sql:1741`, `:2018`). It is set at account setup (`pages/account-setup/account-setup.tsx`) and read in `task-work-log-controller.ts` and `task-recurring-controller.ts:203`.
- **No organization timezone exists.** There is no timezone column on `organizations` or `teams`. `users.timezone_missing` (`1_tables.sql:592`) only flags users who have none.
- `member_time_off.timezone` is a text label per leave row. `client portal contact` also has its own `timezone`.
- The owner's timezone is the closest thing to an org timezone, but it is not defined as one.

### 6. "Week starts on"
- **No setting.** Nothing is stored for org or user.
- Hard-coded Monday: `task-work-log-controller.ts:121` and `:1415` use `date_trunc('week')`. Frontend uses `isoWeek` (`pages/home/todo-list/todo-list.tsx:368`). `home-page-controller.ts:470,564` use moment `startOf("week")`, which depends on the locale.
- Saturday to Friday has no precedent anywhere. It must be computed from a new `weekStart` setting.

### 7. People in several teams, current team and org
- One `users` row, many `team_members` rows (`user_id`, `team_id`, `role_id`, `active`, `is_guest`). `teams.organization_id` links each team to the org, and `teams.user_id` is the team owner.
- The current team is `users.active_team` (`1_tables.sql:1736`), changed by `teams-controller.ts activate` (:120, which also refreshes the session through `deserialize_user`). `req.user.team_id` is that team in the session and `req.user.owner_id` is the team owner (`teams.user_id`), which is how the org is found.
- A person has a different `team_member_id` and role in each team. One person may be a member in one team and an admin in another. The "one timesheet per person per org" rule therefore needs a key of (user_id, organization_id, week), never `team_member_id`.

### Simplest way to get required and reported hours
Key everything by `(user_id, organization_id)` and do not use `team_member_id` as the owner.

**Required** (one user, one week of 7 dates):
1. Resolve the org from the active team (`teams.organization_id`).
2. `hours_per_day` and the `organization_working_days` flags from the org.
3. For each of the 7 dates (Saturday to Friday), required = `hours_per_day` if the weekday is a working day and the date is not in `organization_holidays` (exact date or recurring month and day), else 0. Sum over the week.
4. Reuse `calculate_member_capacity` only as a cross-check. Use `base_hours − holiday_hours` from it for any one team member of that person in that org. These two columns do not depend on the member, so any one active `team_member_id` in the org gives the same answer.

**Reported:**
1. Logged = `SUM(task_work_log.time_spent)` for the user across all teams in the org, grouped by the user's local date (`users.timezone_id`), for the 7 dates. Joined through task, project and team to the org.
2. Leave = approved `member_time_off` rows for **all** of the user's `team_member_id` values in the org, expanded per day. For each day take `MAX` across rows, not `SUM`. One day is then counted once, even if the same leave was booked in two teams. Count only working days that are not holidays. Full day is `hours_per_day`. Partial is `LEAST(hours_off, hours_per_day)`.
3. Reported = logged + leave.

### Gaps
1. No `weekStart` setting. Saturday to Friday must be added (org setting) and every weekly query must use it.
2. No org timezone. Needs a decision: the week boundary and "which day" for every person. Proposed: a new `organizations.timezone`, falling back to the owner's `users.timezone_id`.
3. `working_hours` and `hours_per_day` are duplicates. Only `hours_per_day` is live. The timesheet should read `hours_per_day` and the old column should be removed or marked unused.
4. No per-person weekly target (part-time). The spec uses a fixed org target, so this is out of scope unless asked.
5. Holiday type is ignored. Spec says public holidays reduce required time. Today every row in `organization_holidays` does, including Company or Personal types. Decide whether to filter by type.
6. Leave is stored per team, so duplicates are possible (Section 3). The query above de-duplicates with `MAX` per day. No migration is needed for the first version. Longer term a (user, org) leave key would be cleaner.
7. Leave status: only `approved` counts today. A member's own leave is `pending` until an admin decides it. Decision needed: whether pending leave counts as reported. Recommended: no, to match the capacity function.
8. Leave rows are timestamps in a stored timezone and may cross the week boundary. The day expansion must be clamped to the Saturday to Friday week.
9. No function takes a user and an org. `calculate_member_capacity` is per team member and subtracts leave. A new SQL function or TypeScript service (for example `getUserWeekHours(userId, orgId, weekStart)`) is needed. It should reuse the same holiday and working-day rules as `shared/task-hours.ts:83`.
10. The Holidays UI is under Admin Center only, so non-admin members cannot see it in settings. Members need a read-only list of the holidays in their week (`GET /holidays/organization` is already open to members).
11. A member who is in the org only through a team that was later removed or deactivated (`team_members.active = FALSE`) still has logged time. The reported query should not depend on `active`.
12. **Leave days are dated in the member's timezone (decided in S2).** Leave day expansion uses the member's `users.timezone_id` (or `TIMESHEET_DEFAULT_TZ`), the same as logs, not `start_date::DATE` in the session timezone as the capacity function does. The difference is on purpose: a week must put a log and a leave on the same local day. Leave stored near midnight can therefore land on a different day than in the capacity view. **Replaced for leave on 30 Dec 2026** (decision 4 under "Time off and timesheets"): leave dates are now plain calendar dates; logs are still dated in the member's timezone.

### Decisions after Prompt 2
| Question | Decision |
|---|---|
| Does pending leave count as reported time? | No. Only approved leave counts, as in the capacity function. Pending leave still shows in the Leave row, greyed out and labelled "pending". A short week can still be submitted. If the leave is approved later, the reported total updates. |
| Does holiday type matter? | Not in v1. Every `organization_holidays` row lowers required hours. If optional holidays are added later, add a "reduces required hours" flag per holiday type. |
| Organization timezone | None is added. Weeks and the Friday deadline use each member's `users.timezone_id`. The Monday approver digest uses the approver's timezone. |
| Week start | `week_start_day` goes in `timesheet_settings`. Default Monday, Saturday for the client. Existing Monday-based queries stay as they are. |
| `working_hours` vs `hours_per_day` | Use `hours_per_day`. Default weekly target = `hours_per_day` × number of working days. A per-member override goes in `timesheet_member_settings`. Removing the duplicate column is a separate cleanup ticket. |
| Leave stored per team | Key on user and org. Expand approved rows into days and take the larger value per day across teams, not the sum. |

Effect on the Gaps list above: gaps 2, 5 and 7 are decided as in the table. Gap 1 is resolved by `week_start_day`. Gap 3 is deferred to a cleanup ticket. Gap 4 is handled by the per-member override in `timesheet_member_settings`, so it is now in scope. Gaps 6 and 8 to 11 still stand. Pending leave needs a status field in the Leave row data, so the grid can grey it out.

## Roles and approvers

Paths are under `worklenz-backend/` or `worklenz-frontend/`. Graphify returned only unrelated frontend nodes for these queries, so every finding was confirmed in the files.

### 1. Where roles are defined
- **DB:** `roles(id, name, team_id, default_role, admin_role, owner)` (`database/sql/1_tables.sql:1110`). **Roles are per team.** Each new team gets its own rows (`database/sql/4_functions.sql:529-532`, `:574-577`): Member (`default_role`), Admin (`admin_role`), Team Lead (`admin_role = TRUE`), Owner (`owner = TRUE`). A user's role is `team_members.role_id`.
- **Guest** is not a roles row. It is `team_members.is_guest` (`shared/guest-access-sql.ts` `teamMemberIsGuestPredicate`), set by a project invitation. `GUEST_ROLE_NAME = "Guest"` and `DEFAULT_ROLES` in `shared/organization-permissions.ts:10-18` are only labels for permission schemes.
- **Trap:** `roles.admin_role` is TRUE for Team Lead as well as Admin. `is_admin(user, team)` (`4_functions.sql:5424`) reads that flag, so **session `is_admin` is TRUE for Team Leads**. The time-off code already works around this (`controllers/schedule-v2/time-off-controller.ts:93-95`, `isTimeOffApprover = user.owner || actor.is_admin`, with `actor.is_admin` decided by role name).
- **Backend:** `shared/team-permissions.ts`: `TEAM_ROLE_NAMES` (Owner, Admin, Team Lead, Member), `normalizeTeamRoleName`, `getEffectiveTeamRole(user)` (owner flag, then `role_name`, then `is_admin`), `canManageTargetRole`, `canAssignManagerRelationship`, `getTeamMemberRoleName`.
- **Frontend:** `types/roles/role.types.ts` (`ROLE_NAMES`, `getRoleColor`), `utils/role-permissions.utils.ts` (`getSessionRoleName`, `canManageUserRole`), session type `types/auth/local-session.types.ts` (`is_admin`, `role_name`, `is_guest`).

### 2. `team_members.reports_to_member_id`
- Migration `database/pg-migrations/1758412800000_add_reports_to_team_members.js`: nullable UUID, self-FK `fk_reports_to_member`, `ON DELETE SET NULL`, indexed. The Team Lead role was added by `1758326401000_add_team_lead_role_migration.js`.
- **One value per `team_members` row.** A member has at most one Team Lead. There is no table for several.
- Set in the UI: Settings > team members (`components/settings/update-member-drawer.tsx:359,418,491`, `assign-manager-drawer.tsx`), the team hierarchy view (`components/settings/team-hierarchy/team-hierarchy.tsx`), and Home > My team (`pages/home/home-my-team/HomeMyTeam.tsx:148`, `pages/settings/team-members/hooks/useTeamMembersList.ts:183`). The list shows it in `TeamLeadCell.tsx`.
- Every reader:
  - `controllers/team-management-controller.ts`: `assignManager` (reads :27, writes :70), `bulkAssignMembers` (reads :118, :160-169 circular check, writes :186), remove-assignment (:232-259), hierarchy query (:293-320).
  - `controllers/team-members-controller.ts:892,894` (list with `current_team_lead_name`) and `:1019`.
  - SQL views `team_lead_managed_members` and `team_lead_member_stats` (`1758412801000_create_team_lead_member_views.js`, fixed in `1758412803000`). The view walks **indirect reports too** (recursive, `level` up to 10) and only counts managers whose role is Team Lead.
  - Consumers of the view: `controllers/team-lead-reports-controller.ts` (`getMyTeamMembers`, time log summary, member logs, performance), `controllers/reporting/team-lead-members-controller.ts`, `shared/assignee-task-scope.ts`, `shared/team-permissions.ts getManagedMembers`.
- **Per team.** The column points at a `team_members.id` in the same team, so a person in two teams has two rows and can report to a different Team Lead in each. The assign code checks the manager is in the **active team**, so a person cannot report across teams.
- Rules in code: only a plain Member can be assigned to a Team Lead (`canAssignManagerRelationship`). Only Owner or Admin can assign. Bulk assign refuses a member already under another Team Lead, but the single assign (`assignManager`) allows reassigning. The bulk path blocks a Team Lead reporting to themself and circular chains. The single path does not check for circles, but only Members can be assigned, so it cannot form one.
- **Note:** an Admin or Owner, or a Team Lead, has `reports_to_member_id = NULL` today. The assign code cannot give them a manager.

### 3. Helpers that check roles
Backend:
- `isTeamOwner(user)` (`user.owner`), `isTeamAdmin`, `hasTeamAdminPrivileges` (Owner or Admin by role name), `canManageTeamMembers`, `isTeamLeadFromSession`, `isTeamLead(userId, teamId)` (DB), `getManagedMembers(teamMemberId)` (in `shared/team-permissions.ts`).
- `isOrgOwnerOrAdmin(user, actorIsAdminRole)`: its comment says it is the only pair that approves time off. It trusts `session.is_admin`, which is wrong for Team Leads, so use the role-name version in `time-off-controller.ts`.
- `hasTeamMemberManagementAccess` (`shared/organization-permissions.ts:224`).
- Middleware `middlewares/validators/team-owner-or-admin-validator.ts`, used on the holiday and team-lead-reporting routes. `middlewares/verify-reporting-scope.ts` checks a target `member` is in the caller's org.
- Time-off already has an actor context: `getActorContext(userId, teamId)` returning `actor_team_member_id`, `role_name`, `is_admin` for the **session team**. Reuse this pattern.
- Tests that pin the behaviour: `tests/time-off-permissions.spec.ts` (Team Lead is not an approver), `tests/team-lead-verification-migration.spec.ts`, `__tests__/assignee-task-scope.test.ts`.

Frontend:
- `useAuthService().isOwnerOrAdmin()` (`services/auth/auth.service.ts:39`, by role name). `hooks/useAuditLogPermissions.ts`, `hooks/useCanEditReports.ts`, `hooks/useAuthStatus.ts` use it.
- `TeamLeadGuard` wraps the team-lead report routes in `app/routes/main-routes.tsx:521-540`.
- There is **no `isTeamLead()` method** on the auth service. A hook would be needed to hide or show approver screens.

### 4. What exists from the Team Lead PRD
- **Built:** Team Lead role, `reports_to_member_id`, assign and hierarchy APIs (`/team-management`), the hierarchy and manager screens in Settings, Home > My team (`/worklenz/home/my-team`, tabs include Time off via `TeamTimeOff.tsx`), and Team Lead reports (`/worklenz/team-lead-reports/*`: overview, export). APIs under `team-lead-reports-api-router.ts` (`/my-team-members`, `/team-time-logs-summary`, `/member-time-logs/:memberId`, `/team-performance`) and `team-lead-reporting-api-router.ts` (`/team-leads-with-members`, Owner or Admin only).
- **Not built:** any approval step by a Team Lead (time off is Owner or Admin only), a "needs my approval" queue, a way for a Team Lead to be a person's manager if that person is not a plain Member, and org-wide hierarchy.

### 5. Existing person-to-person mappings we could copy
- `client_portal_approval_approvers` (`pg-migrations/1791372078302_client-portal-approval-approvers.js`): several approvers per request, ordered by `position`, unique `(approval_id, contact_id)`, "first to decide settles it". It is the closest pattern for **optional approvers** (shape only, since it points at client contacts, not team members).
- `time_off_task_resolutions` and the time-off approval fields (`status`, `decided_by`, `decided_at`, `decision_note` in `1796700000000_time_off_approval.js`): the pattern for a decision record.
- `project_members` and `tasks_assignees` map a person to a project or task. They are not approver tables.
- No watcher, reviewer or follower table was found.

### Decisions after Prompt 3
| Question | Decision |
|---|---|
| Two Team Leads | Both are mandatory approvers. The first to decide settles it. The other sees who decided and when. |
| Admin approving across teams | Not org-wide. The Owner can approve anyone in the org. An Admin can approve people who share at least one team where that Admin holds the Admin role. For someone with no Team Lead, the fallback is the Owner plus the Admins of that person's teams. |
| Guests | Excluded. No My week tab, and not counted in compliance or reminders (PRD FR-6). |
| Role checks | Always check roles by name. Never use `is_admin` or `roles.admin_role` (also added to Project rules, rule 14). |

### Proposed function: who can approve user X's week
Key by `(user_id, organization_id)`. Roles are read per team, by role name.

```
getApprovers(subjectUserId, orgId) -> {
  mandatory: User[]   // direct Team Lead of the subject in each team (one or more)
  optional:  User[]   // up to 3, from timesheet_optional_approvers
  fallback:  User[]   // Owner + Admins of the subject's teams, used only when mandatory is empty
}
canApprove(actorUserId, subjectUserId, orgId) -> boolean
```
1. If the subject is a guest (`team_members.is_guest` in every active team of the org), there is no timesheet. Return false.
2. If `actorUserId === subjectUserId`, return false.
3. Subject teams = the subject's active `team_members` rows whose team is in the org (`teams.organization_id`).
4. **Mandatory:** for each of those rows with `reports_to_member_id` set, take that member's user, but only if that member is active and holds the Team Lead role by name. Direct manager only (not the recursive view). Several teams can give several mandatory approvers.
5. **Optional:** up to 3 user ids from `timesheet_optional_approvers`, active in the org, excluding the subject.
6. **Owner:** the actor is `organizations.user_id` for the org. Can approve anyone.
7. **Admin:** the actor holds the Admin role (by name) in a team that the subject also belongs to. Only those subjects.
8. `canApprove` is true if the actor is in mandatory, optional, the Owner, or an Admin with a shared team. Owner and Admin can approve even when a Team Lead exists.
9. **Fallback** (shown when mandatory is empty): the Owner plus the Admins of the subject's teams. Every non-guest week then has at least the Owner.
10. De-duplicate by user id. The first decision wins. The timesheet `version` check returns 409 with who decided and when, and the UI shows that to the other approvers.

Suggested new table, copying the client-portal shape: `timesheet_optional_approvers(id, organization_id, user_id, approver_user_id, position, created_at, UNIQUE(user_id, approver_user_id), CHECK(user_id <> approver_user_id))`, max 3 per `user_id` enforced in the service. Keyed by user ids, not `team_member_id`, to match "one timesheet per person per org".

### Edge cases
| Case | Behaviour |
|---|---|
| No Team Lead in any of the subject's teams | Mandatory is empty. Fallback is the Owner plus the Admins of the subject's teams. |
| Team Lead approves themself | `canApprove` returns false. A Team Lead has no manager, so their week goes to the fallback (Owner plus Admins of their teams). Being someone's optional approver does not change this. |
| The only Admin or Owner | Nobody else can approve their week. Per Demo vs build: auto-approved if they are the only Owner or Admin, otherwise a fallback approver. Record the auto-approval with a note in the decision record. |
| Owner's own week | Admins of the Owner's teams can approve it, unless the Owner is the only Owner or Admin. |
| Admin's own week | The Owner approves it, or another Admin who shares a team. Never themself. |
| Two teams, two Team Leads | Both are mandatory. The first decision settles it. The other sees who decided and when. |
| Admin in team A, subject only in team B | Cannot approve. They share no team where they are Admin. |
| Team Lead in team A, Member in team B | Role read per team. They approve only people who report to them in team A. |
| Team Lead removed (`ON DELETE SET NULL`) or deactivated | Clears or is filtered out. The subject falls to the fallback. |
| Team Lead is also an optional approver | One entry after de-duplication. |
| Guest | No timesheet, no My week tab, not in compliance or reminders. |
| Actor's active team differs from the subject's | The check does not depend on the session team. Use all of the actor's active team memberships. |
| Subject leaves a shared team after submitting | Approval rights are checked at decision time. Admins who no longer share a team lose them. The Owner and the mandatory Team Lead still stand. |

### Gaps
1. No `isTeamLead` on the frontend, and no "can approve X" API.
2. `reports_to_member_id` is per team and single. Several approvers need the new table.
3. The Owner is `organizations.user_id`. Owner and Admin roles also exist per team. The Admin rule above needs a "shares a team where I am Admin" query that does not exist today.
4. `is_admin` and `roles.admin_role` are TRUE for Team Leads. Every new check uses role names.
5. The recursive view includes indirect reports. Approval uses the direct manager only.
6. Admins, Owners and Team Leads cannot be assigned a manager in the current UI, so their own week depends on the fallback rules.
7. Guest exclusion needs a guest filter in the compliance and reminder queries (`teamMemberIsGuestPredicate` in `shared/guest-access-sql.ts` already exists). A person who is a guest in one team and a Member in another is not a guest. Decide per user: guest only if guest in every active team of the org.

## UI and routing

Paths are under `worklenz-frontend/src/` unless stated. Graphify returned a generic frontend subgraph (store, auth, constants) and no sidebar-specific nodes, so each finding was confirmed in the files. The spec folder `specs/timesheets/` does not exist. The specs are still in `specs/timesheets/`.

### 1. Home sidebar: items, routes, hiding
- **Items are declared in one registry:** `features/navigation/nav-registry.tsx`, `HOME_NAV_SURFACE` (lines ~48-95). Each item is `{ key, label: { i18nNs: 'home-sidebar', i18nKey, defaultValue }, icon }`. Current keys: overview, my-tasks, calendar, inbox, log-time, todo, my-team. The surface type is in `features/navigation/nav-registry.types.ts` (`SurfaceKey`, `NavItem`).
- **Sidebar component:** `pages/home/home-left-sidebar/HomeLeftSidebar.tsx`. It renders `components/nav-rail/NavRail` from `useNavPreferences('home')` (pin, unpin, reorder, collapse). Its `HomeView` union (lines 41-48) lists the keys and must get `'my-timesheet'`. Labels come from `public/locales/en/home-sidebar.json`.
- **Hiding by role:** `NavItem` has `guestExcluded` and `adminOnly` (`nav-registry.types.ts:37-40`). `features/navigation/resolveNavState.ts:21-22` applies them: `guestExcluded` hides it from guest-only users, `adminOnly` hides it from anyone who is not Owner or Admin. There is no flag for "Team Lead" or "approver".
- **Hiding by plan:** there is none in the registry. Plan is handled in the page (see 3). The Planner rail stays visible and the content shows a locked preview.
- **Routes:** each item is a child route of `/worklenz/home` in `app/routes/main-routes.tsx` (~340-420): `{ path: 'my-team', element: <Suspense fallback={<InlineSuspenseFallback />}><HomeMyTeam /></Suspense> }`. `pages/home/HomeLayout.tsx` derives `activeView` from the URL and calls `navigate('/worklenz/home/<key>')` on select. Lazy imports use `ChunkErrorHandler.wrapLazyImport`. The whole Home branch sits behind `GuestRedirect`.

### 2. Adding `home/my-timesheet`
1. `nav-registry.tsx`: add `{ key: 'my-timesheet', label: { i18nNs: 'home-sidebar', i18nKey: 'myTimesheet', defaultValue: 'My Timesheet' }, icon: <FieldTimeOutlined /> (or similar), guestExcluded: true }` to `HOME_NAV_SURFACE`. Do **not** set `adminOnly`: members need My week.
2. `HomeLeftSidebar.tsx`: add `'my-timesheet'` to `HomeView`.
3. `main-routes.tsx`: add a lazy `HomeMyTimesheet` and a `my-timesheet` child next to `my-team`.
4. `public/locales/en/home-sidebar.json` plus the other languages: `myTimesheet`.
5. Check `useNavPreferences` / `resolveNavState` tests (`resolveNavState.test.ts`) and the `CustomizeHomeModal` list so a new item shows for users with saved nav order. Existing users with a saved order may need the item appended. Not verified here.
6. Tabs inside the page: follow `HomeMyTeam.tsx`, which uses AntD `Tabs` with `?tab=` in `useSearchParams` (`TIME_OFF_TAB`, lines 78 and 410-420). Use `?tab=my-week|approvals|approvers|reports`, default `my-week`. Child routes are the alternative, but the existing Home pages use search params.

### 3. Locked preview on Pro
- **Pattern:** `pages/schedule/PlannerLayout.tsx`.
  - `canUseFeature(currentSession, 'planner_<view>')` (`utils/subscription-utils.ts:128`) decides access.
  - When locked, the rail stays clickable and the content pane renders `<FeatureUpgradePreview title description features mockup />` (`components/upgrade/FeatureUpgradePreview.tsx`) with a blurred mockup (`components/upgrade/mockups/Planner*PreviewMockup.tsx`).
  - `UpgradeOverlayCard` (same file) is the crown icon, title, checklist and "Upgrade Now" card, which dispatches `toggleUpgradeModal` (`features/admin-center/admin-center.slice`). Use it directly to overlay real blurred content.
  - Copy lives in `public/locales/en/upgrade-preview.json` under `cards.<feature>.*`.
- **Plan check:** `canUseFeature` looks in `session.entitlements` when enforced. Otherwise it falls back to `LEGACY_BUSINESS_FEATURES` (`subscription-utils.ts:92-105`, Business only). A new key (for example `timesheet_approvals`) must be added to **that set** and to the backend feature registry as `business()` (`worklenz-backend/src/shared/entitlements/feature-registry.ts`, see the Time logging section). Do not use `time_logging`, which is `pro()`.
- Same pattern for Finance and Client Portal: `components/upgrade/financeFeaturePreviews.tsx`, `clientPortalFeaturePreviews.tsx`.
- New files needed: `components/upgrade/mockups/TimesheetPreviewMockup.tsx` and `cards.timesheets` in `upgrade-preview.json`.

### 4. Org settings page to copy
- **Page:** `pages/admin-center/settings/settings.tsx` (Admin Center > Settings). It composes `OrganizationCalculationMethod`, `UtilizationThresholds` and `HolidayCalendar` (`components/admin-center/overview/holiday-calendar/HolidayCalendar.tsx`, 780 lines). Page header is `components/common/WorklenzPageHeader`.
- **State:** `features/admin-center/admin-center.slice.ts` (`fetchHolidaySettings`, `updateHolidaySettings`, `fetchHolidays`), read with `useAppSelector(state => state.adminCenterReducer)`. Forms use AntD `Form`. Working days and hours go through `scheduleAPIService` (`api/schedule/schedule.api.service.ts`).
- **API client:** `api/holiday/holiday.api.service.ts` (axios `apiClient`, `IServerResponse<T>`, types in `types/holiday/holiday.types.ts`).
- **Permission check:** route level. `app/routes/admin-center-routes.tsx` wraps all of Admin Center in `AdminCenterGuard` (`useAuthService().isOwnerOrAdmin()`, redirect to `/worklenz/unauthorized`). Per-page extra guard via `ownerOrAdminOnly` in `lib/admin-center-constants.ts` and `OwnerOrAdminRouteGuard`. Server side: `teamOwnerOrAdminValidator` on the holiday routes.
- The timesheet Settings tab sits inside Home, not Admin Center, so it needs its own check: hide the tab unless Owner or Admin, and enforce it on the server (see Roles and approvers).

### 5. Components to reuse
| Need | Reuse |
|---|---|
| Table | AntD `Table` through `shared/antd-imports`, `components/TablePagination.tsx`, `CustomTableTitle.tsx` (see `TeamTimeOff.tsx`) |
| Status tag | Copy `pages/home/home-my-team/time-off/TimeOffStatusTag.tsx` (pending orange, approved green, rejected red, cancelled default) into a `TimesheetStatusTag` |
| Avatars | `components/CustomAvatar.tsx`, `Avatar.tsx`, `AvatarGroup.tsx`, `components/common/single-avatar` |
| Modals for reject or cancel with a reason | `time-off/RejectTimeOffModal.tsx`, `CancelTimeOffModal.tsx` |
| Drawer for a decision | `time-off/ResolveTasksDrawer.tsx` pattern |
| Pending leave in the grid | Time-off entries and `useFetchTimeOffQuery` in `api/schedule/scheduleApi.ts`; `features/schedule/leaveMarkers.tsx` |
| Page header | `components/common/WorklenzPageHeader.tsx` |
| Empty or loading | `components/suspense-fallback` (`InlineSuspenseFallback`), AntD `Empty`, `Skeleton` |
| Date or time input | `components/time-entries/LogTimeModal.tsx` (explicit start, end, time) and `utils/timeUtils.ts` (`computeTimeRangeSplits`) |
| Time-log create or edit from a grid cell | `api/tasks/task-time-logs.api.service.ts` (see Time logging) |
| Upgrade overlay | `FeatureUpgradePreview`, `UpgradeOverlayCard` |

Not found: no editable-cell table component (`EditableCell`) and no AntD week picker (`picker="week"`) in the repo. The weekly grid and the Saturday-to-Friday week navigator must be built. AntD's week picker follows the locale week start, so it cannot be used for Saturday. Use a custom prev, next and "this week" control.

### 6. Conventions (AGENTS.md, DESIGN.md, package.json)
- **Stack:** React 19, AntD `^5.26.2`, `@ant-design/icons ^4.7`, Redux Toolkit `^2.2.7` (RTK Query available), react-router-dom 7, i18next 26, dayjs, Vitest 4.
- **Imports:** AntD components come from `@/shared/antd-imports`.
- **Server state:** two styles exist. Axios services plus slices (`api/holiday`, `features/admin-center`) and RTK Query (`api/schedule/scheduleApi.ts`, registered in `app/store.ts` at the reducer and middleware lines, ~122, 155, 294). The time-off screens and the new approvals use RTK Query. Recommended for timesheets: tag invalidation, optimistic cell updates and the `version` 409 handling fit it.
- **Theme:** `theme.useToken()` tokens, no hard-coded colours, dark and light both. Some older sidebar code hard-codes `rgba` colours. Do not copy that. Radii 6 and 8.
- **i18n:** `useTranslation('<ns>')`, every `t()` has `defaultValue`. Namespaces are JSON files in `public/locales/<lng>/` (`home.json`, `home-sidebar.json`, `upgrade-preview.json`, `time-entries.json`, `admin-center/*.json`). New namespace `timesheets.json` (add the other languages as the project does). `src/i18n.ts` preloads only `common`, `home` and a few more, the rest load on demand.
- **Structure:** pages in `pages/<area>/`, feature slices in `features/<name>/`, API clients in `api/<name>/`, types in `types/<name>/`, hooks in `hooks/`, shared UI in `components/`. Named exports, strict TypeScript, no `any`, loading, empty and error states, tests next to the file (`*.test.tsx`).
- **Role check on the frontend:** reuse `getSessionRoleName(session)` and `ROLE_NAMES` (`utils/role-permissions.utils.ts`, `types/roles/role.types.ts`). They read `role_name` and the `owner` flag, not `is_admin`. `hooks/useTimeOffRole.ts` is the template: it returns `isApprover = Owner or Admin` and the member id, name and email. `useAuthService().isOwnerOrAdmin()` is by role name too. `TeamLeadGuard` in `main-routes.tsx` (~239) checks `isTeamLeadRole(session.role_name)`.

### Closest screen to Approvals: My team > Time off
`pages/home/home-my-team/TeamTimeOff.tsx` (649 lines), mounted as a tab of `HomeMyTeam.tsx` (`?tab=time-off`).
- Header with `Statistic` cards, filters (`Segmented` for period, `Select` for status, member and type), AntD `Table` with `TablePagination`, an AntD `Alert` for conflicts, a calendar view.
- Uses RTK Query hooks (`useFetchTimeOffQuery`, `useFetchTimeOffConflictsQuery`, `useFetchWorkingCalendarQuery`) and `useTimeOffRole()`.
- Default status filter depends on role: `isApprover ? 'pending' : 'all'`. A good model for the Approvals tab, which should open on "pending".
- Row actions: Approve opens a drawer, Reject opens a modal with a reason, Cancel opens a confirm modal. The same pattern fits approve, reject and reopen.
- Tests exist (`TeamTimeOff.test.tsx`). Copy the structure for Approvals tests.

### Role hook decision
Reuse `getSessionRoleName` and `ROLE_NAMES`, but a new `useTimesheetRole()` is needed. The existing hooks only answer "Owner or Admin". The tabs need more:
- **My week:** any non-guest. Guests are excluded (`isSessionGuest` in `utils/guest-session`).
- **Approvals:** Owner, Admin, or anyone who is a mandatory or optional approver. A Team Lead is an approver only when someone reports to them, and an optional approver can be a plain Member. The session cannot say that, so it must come from the server.
- **Approvers (assign):** Team Lead and Owner/Admin (by role name).
- **Reports:** Owner, Admin, Team Lead (scope narrower for a Team Lead).
- **Settings:** not a tab. Org settings live in Admin Center > Settings > Timesheets (decision 4 after Prompt 4). My Timesheet shows Owner and Admin a link to it.
`useTimesheetRole()` returns `{ role, isGuest, isOwnerOrAdmin, isTeamLead, isApprover, canSeeReports, canEditSettings }` from the session plus one cheap RTK Query call (for example `GET /timesheets/me/capabilities`) for `isApprover` and the pending count. Never use `is_admin`. Keep it in `hooks/useTimesheetRole.ts` with a test.

### Proposed frontend files
```
worklenz-frontend/src/
  api/timesheets/
    timesheetsApi.ts                  # RTK Query createApi; register in app/store.ts (reducer + middleware)
    timesheets.api.types.ts           # or types/timesheets/
  types/timesheets/
    timesheet.types.ts                # Timesheet, TimesheetStatus, GridRow, LeaveRow, Approver, Settings
  hooks/
    useTimesheetRole.ts               # reads only GET /timesheets/me/capabilities
    useTimesheetRole.test.ts
    useTimesheetWeek.ts               # week start from settings, Saturday-to-Friday math, member timezone
  pages/home/home-my-timesheet/
    HomeMyTimesheet.tsx               # page shell, Tabs with ?tab=, plan gate, role gate
    HomeMyTimesheet.test.tsx
    my-week/
      MyWeekTab.tsx
      WeekNavigator.tsx               # prev / next / this week (not AntD week picker)
      TimesheetGrid.tsx               # task x day grid, saves via task-time-logs API
      GridCell.tsx                    # editable cell (new; none exists)
      LeaveRow.tsx                    # approved and greyed "pending" leave
      WeekSummary.tsx                 # required vs reported, short-week hint
      SubmitModal.tsx                 # submit / resubmit, short-week confirmation
      RejectedBanner.tsx              # approver, time, reason at the top
    approvals/
      ApprovalsTab.tsx                # modelled on TeamTimeOff.tsx, default filter pending
      ApprovalsTable.tsx
      TimesheetReviewDrawer.tsx
      RejectTimesheetModal.tsx        # copy of RejectTimeOffModal pattern
      BulkApproveModal.tsx            # confirms short weeks
    approvers/
      ApproversTab.tsx
      OptionalApproversSelect.tsx     # max 3
    reports/
      TimesheetReportsTab.tsx         # FR 3.2.21, per-person required hours
    settings-link/
      TimesheetSettingsLink.tsx       # Owner/Admin only: link to Admin Center > Settings > Timesheets (no tab)
    components/
      TimesheetStatusTag.tsx          # copy of TimeOffStatusTag
      TimesheetLockedPreview.tsx      # wraps FeatureUpgradePreview for Pro
      ConflictBanner.tsx              # 409: who decided first
  components/upgrade/mockups/TimesheetPreviewMockup.tsx
  components/admin-center/overview/timesheet-settings/
    TimesheetSettings.tsx             # week_start_day, lock, strict submit, back/forward windows; copy HolidayCalendar structure
    TimesheetSettings.test.tsx
  api/timesheets/timesheetSettingsApi.ts # or endpoints inside timesheetsApi.ts
  features/timesheets/
    timesheetUiSlice.ts               # only UI state (selected week, filters); server data stays in RTK Query
  # edits to existing files
  features/navigation/nav-registry.tsx            # my-timesheet item
  pages/admin-center/settings/settings.tsx         # mount <TimesheetSettings /> (Business plan only, locked preview on Pro)
  utils/role-permissions.utils.ts                  # add isTeamLead() by role name
  pages/home/home-left-sidebar/HomeLeftSidebar.tsx # HomeView union
  app/routes/main-routes.tsx                      # my-timesheet route
  app/store.ts                                    # timesheetsApi + timesheetUiSlice
  utils/subscription-utils.ts                     # add 'timesheet_approvals' to LEGACY_BUSINESS_FEATURES
public/locales/en/timesheets.json                 # new namespace, other languages as the repo does
public/locales/en/home-sidebar.json               # myTimesheet
public/locales/en/upgrade-preview.json            # cards.timesheets
```
Every component above needs a test next to it (RTL with accessibility checks, per AGENTS.md), and loading, empty and error states.

### Gaps
1. No editable-cell table and no Saturday-capable week picker. Both must be built.
2. Nav items can only be hidden for guests or non-admins. The tabs hide by role inside the page.
3. No frontend `isTeamLead` helper. `isTeamLeadRole` exists in `main-routes.tsx` only.
4. Approver status cannot be derived from the session. One capabilities endpoint is needed.
5. `timesheet_approvals` must exist in both the frontend `LEGACY_BUSINESS_FEATURES` and the backend registry, or the Pro preview will not lock.
6. Saved nav preferences: confirm a new Home item appears for users who customised the rail.
7. Resolved: Settings is not a Home tab. It goes in Admin Center > Settings > Timesheets, behind the existing `AdminCenterGuard` plus a server validator.
8. The repo has two data-fetching styles. Pick RTK Query for this feature and say so in the PR.

### Decisions after Prompt 4
1. **Weekly grid:** AntD `Table` with `InputNumber` cells. Saves go through the existing time-log APIs (`api/tasks/task-time-logs.api.service.ts`). No new library.
2. **Week navigator:** custom (previous, this week, next, with a Saturday-to-Friday label). It is limited by the back and forward window settings.
3. **Capabilities endpoint:** `GET /api/v1/timesheets/me/capabilities` returns `{ hasTimesheet, isApprover, canManageApprovers, isOrgAdmin, approvalsLocked }`. `useTimesheetRole()` reads **only** from this endpoint.
4. **Org timesheet settings** live in **Admin Center > Settings > Timesheets** (`AdminCenterGuard` plus a server validator). My Timesheet shows admins a **link** to it, not a tab. The page therefore has four tabs: My week, Approvals, Approvers, Reports.
5. **`isTeamLead()`** is added next to `getSessionRoleName` in `utils/role-permissions.utils.ts`, checking by role name.
6. **The new Home item must appear for users with a customised rail order.** Verify this in the first frontend build step (see `useNavPreferences` and `resolveNavState`), before any tab work.

Effect on the text above: the Settings tab references (the Settings tab in "Role hook decision", the Settings row in the proposed file list, and gap 7) are replaced by decision 4. Role hook inputs come from decision 3 and decision 5.

## Notifications and jobs

Paths are under `worklenz-backend/` unless stated. Graphify found `NotificationsService`, `EmailNotificationsService` and the cron package, but no edges between them, so each finding was confirmed in the files.

### 1. In-app notifications
- **Table:** `user_notifications(id, message, user_id, team_id, read, created_at, updated_at, task_id, project_id)` (`database/sql/1_tables.sql:2033`). The insert in `createNotification` also writes `comment_id`, `message_key`, `message_params`, `notification_type_key` and `url`.
- **Service:** `src/services/notifications/notifications.service.ts`.
  - `createNotification(request)` (~:170) inserts the row, then calls `sendNotification`.
  - `sendNotification(receiver)` (:120) builds a `WorklenzNotification` (`notification.ts`) and emits `SocketEvents.NOTIFICATIONS_UPDATE` to the room `user:<userId>` with `IO.emitToRoom` (`src/shared/io`, `src/socket.io/events.ts:6`). The per-user room is used because `users.socket_id` can be stale.
  - The `url` the bell opens is stored on the row, and `message_key` plus `message_params` let the frontend translate it (`worklenz-frontend/public/locales/en/notifications.json`, for example `timeOffRequested`).
  - Types: `services/notifications/notification-types.ts`. Time off keeps its own constants.
- **Example, time off (the closest pattern):** `src/services/time-off/time-off-notifications.service.ts`.
  - `notifyApproversOfRequest` finds the Owners and Admins (`getOrganizationApproverUserIds`, by role name, Team Leads excluded), drops the requester, and calls `NotificationsService.createNotification` for each with `messageKey: "timeOffRequested"`, `notificationTypeKey: "TIME_OFF_REQUESTED"`, `url: /worklenz/home/my-team?tab=time-off&status=pending`.
  - `notifyRequesterOfDecision` (approve or reject, includes the note, sends nothing when the decider is the requester) and `notifyMemberOnTheirBehalf` (an admin added or cancelled leave) follow the same shape.
  - `publishTimeOffChange` emits `SocketEvents.TIME_OFF_REQUESTED` or `TIME_OFF_DECIDED` (`socket.io/events.ts:149-150`) to `user:<id>` for the member, the requester and every approver, with a small payload, so open screens refetch.
  - Callers: `controllers/schedule-v2/time-off-controller.ts` (:445-448, :794) and `time-off-approval-controller.ts` (:276, :362). All of them catch errors and never fail the request.
- **Time off sends no email.** There is no email call in either time-off controller or service. Only the bell and the socket event.
- **Mute:** `notification_settings(user_id, team_id, email_notifications_enabled, popup_notifications_enabled, show_unread_items_count, daily_digest_enabled)`, edited in `controllers/notification-controller.ts:137-195`. Nothing on the server checks `popup_notifications_enabled` before `createNotification` (grep: only the controller reads it). Time-off notifications therefore always insert and emit.

### 2. Emails
- **Sender:** `src/shared/email.ts`. `sendEmail(email)` and `sendEmailEnhanced(email)` (:395, :400) send through SES or SMTP (`EMAIL_PROVIDER`, `EMAIL_FROM`) and validate with a JSON schema.
- **Templates:** `worklenz-backend/worklenz-email-templates/`. HTML for transactional mail (`team-invitation.html`, `welcome.html`) and Pug for notifications in `email-notifications/` (`daily-digest.pug`, `task-assignee-change.pug`, `task-comment.pug`, `daily-task-reminder.pug`, `weekly-start-summary.pug`, `weekly-end-summary.pug`, `client-portal-new-request.pug`). They are loaded and cached by `shared/file-constants.ts` (`getEmailTemplate(IEmailTemplateType.X)`; add the type in `interfaces/email-template-type.ts` and in `initEmailTemplates`).
- **Wrappers:** `src/shared/email-notifications.ts`, one function per email. Example, daily task reminder (`sendDailyTaskReminder`): get the compiled Pug template, call `sendEmail({ subject, to: [email], html: template(data) })`, catch with `log_error`. `sendTaskComment` is the same with a return value.
- **Locale:** the email functions and templates read no locale or i18n value (no `i18n`, `locale` or `language` in `email-notifications.ts` or the digest services). Emails are English. In-app messages are translated on the client from `message_key`.
- **Mute and opt-out:**
  - Task assignment emails go through `task_updates` rows. `notification_settings.email_notifications_enabled` is read in SQL (`database/sql/4_functions.sql:1732` session data, `:2601` project subscribers, `:3897`); I did not trace which of these gates the `task_updates` queue, so confirm before copying. The cron job `cron_jobs/notifications-job.ts` sends them every 10 minutes and retries up to 3 times (`failed_task_notifications`).
  - Digests use `user_digest_preferences` (daily, weekly start, weekly end, send time) and an unsubscribe token (`controllers/digest-preferences-controller.ts`, `services/digest-unsubscribe.ts`). Each digest email carries `unsubscribeUrl` and `managePreferencesUrl`.
- **For timesheets:** no existing notification setting covers approval emails. Reminders and the Monday approver digest need either a new preference or a reuse of `user_digest_preferences`. See the gaps.

### 3. Cron jobs
- **Runner:** the `cron` package (`CronJob`). `src/cron_jobs/index.ts` `startCronJobs()` registers the email jobs (`startNotificationsJob`, `startDailyDigestJob`, `startProjectDigestJob`, `startDigestScheduler`, `startAnalyticsReportScheduleJob`, plan trial and client purge). `src/bin/www.ts:142-155` calls it **only when `ENABLE_EMAIL_CRONJOBS=true`**. Other jobs start unconditionally from `www.ts`: `startAuditLogRetentionJob`, `startSeatReconciliationJob`, `startCfdDailySnapshotJob`, `startProjectFilesCleanupJob`, `startSprintAutoScheduleJob`, `startTaskExportCleanupJob`, and recurring tasks behind `ENABLE_RECURRING_JOBS`. A job is a file in `cron_jobs/` exporting `startXJob()` that does `new CronJob(schedule, handler, onComplete, true)`.
- **Example, `cron_jobs/notifications-job.ts`:** schedule `*/10 * * * *`.
  - Handler `onNotificationJobTick` returns if `isRunning` is set (guards overlap in one process).
  - It takes a Postgres advisory lock, `pg_try_advisory_lock(hashtext('worklenz-email-notifications'))`, on a dedicated pooled client and returns if another instance holds it (guards several servers).
  - It reads pending `task_updates`, sends, then deletes the rows. A failure increments `attempts`, and after 3 the row moves to `failed_task_notifications`.
- **No double sending:** three layers, used together.
  1. In-process `isRunning` flag.
  2. Session advisory lock released in `finally` on the same client.
  3. A durable record of the send: the queue row is deleted after a successful send (`notifications-job`), or a row is written to `digest_send_log` and `hasSentToday(userId, emailType, tz)` checks it before sending (`cron_jobs/digest-scheduler.ts:57`). The log also records skipped sends (`skip_reason`) and `timezone_missing`.
- **Per-user timezone:** yes, `cron_jobs/digest-scheduler.ts` is the pattern.
  - It runs **every minute** (`* * * * *`, lock key `worklenz-digest-scheduler`).
  - It loads users with `COALESCE(tz.name, 'UTC')` from `users.timezone_id` and flags `timezone_missing`.
  - For each user it compares `moment.tz(user.tz_name).format("HH:mm")` with the user's stored send time and runs the daily, weekly start or weekly end send on an exact match.
  - Once per local day is enforced by `hasSentToday`, which compares dates in the user's timezone.
  - Weekly sends and the Monday conflict rule are in `processWeeklyStart`, `processWeeklyEnd` and `services/digest-send-policy.ts` (`skipDailyForMondayConflict`, `shouldSkipEmptyDigest`, `isSuccessfulDigestSend`).
  - Weekdays there are moment's (Sunday = 0 or locale), not Saturday-based.
- **Closest patterns for timesheets:** the digest scheduler for "Friday deadline in the member's timezone" and "Monday digest in the approver's timezone". The exact-minute match misses a send if the server was down at that minute, so a timesheet job should compare "due and not yet logged" instead of an exact match.

### Gaps
1. No timesheet notification types. Add constants like the time-off ones (submitted, approved, rejected, reopened, reminder, deadline, lock).
2. Approvers must be resolved with the rules in Roles and approvers (Team Leads, optional approvers, fallback), not with `getOrganizationApproverUserIds`, which returns Owners and Admins of the org only.
3. No server check of `popup_notifications_enabled`. Decide whether timesheet bells respect it.
4. No email preference for approvals or reminders. Reuse `user_digest_preferences` or add columns. Emails are English only, so a locale decision is needed if the spec wants translated mail.
5. The email crons only run when `ENABLE_EMAIL_CRONJOBS=true`. Decide whether timesheet jobs follow that flag (self-hosted default) or run always like the audit and seat jobs.
6. The digest scheduler matches an exact `HH:mm`. A timesheet reminder needs a "due and not sent" check using a log table, like `digest_send_log` (a new `timesheet_notification_log` keyed by user, type and week).
7. Guests are excluded from timesheet reminders and compliance (decision after Prompt 3).
8. Notifications are stored under a `team_id`. For an org-wide timesheet choose the team: the member's active team or the first shared team, as `time-off-controller.ts` does with the member's own team.

## Reports

Paths are under `worklenz-backend/src/` unless stated. A setting "Reports count approved time only" must filter `task_work_log` rows to those in an approved timesheet. Graphify had no usable edges for `task_work_log`, so the list was built with `grep` for `task_work_log` and `SUM(...time_spent)` across `src/` and `database/`, then each hit was matched to its function.

### 4. The query builder
`controllers/reporting/time-logs-query-builder.ts` (586 lines). Pure functions, no database access, unit-tested in `tests/time-logs-query-builder.spec.ts`.
- **Used by only three files:** `controllers/reporting/reporting-time-logs-controller.ts` (the Reports > Time Logs page), `time-logs-export.ts` and `time-logs-groups-export.ts`. (`services/audit-log-export/types.ts` imports its types.)
- **Builders:** `buildTimeLogsRowsQuery` (flat or "By task" view, paged, or capped at `TIME_LOGS_EXPORT_ROW_CAP` = 50,000 for exports), `buildTimeLogsChangesQuery` (changes since a timestamp, with removals), `buildTimeLogsTotalsQuery`, `buildTimeLogsGroupsQuery` (group by member, project or client), `buildTimeLogMembersQuery` (member options). Parsers: `parseTimeLogsFilters`, `parseIdList`, `parseTimeLogsView`, `parseTimeLogsGroupBy`, `parsePagination`.
- **Filters** (`ITimeLogsFilters`): `teamId`, `timezone`, `dateFrom` and `dateTo` (inclusive local days in the viewer's timezone, both required for the date filter), `userIds`, `projectIds`, `practiceIds` (with "no practice"), `clientIds` (with "no client"), `billable` and `nonBillable` flags, and `search` (task, project, member, task key, description). Sorting by date, task key, task, member, project, client, duration.
- **Shape:** one `FROM_CLAUSE` (`task_work_log twl` joined to `tasks`, `projects`, `users`, `clients`, `team_members`) and one `buildWhere(bag, filters)`; a `ParamBag` hands out `$n` placeholders. The same `buildWhere` runs over `task_work_log_removals` (`REMOVED_FROM_CLAUSE`), so removed entries match the same filters.
- **Date handling:** `twl.created_at >= (from::date)::timestamp AT TIME ZONE tz` and `< (to::date + 1)...`, index-friendly. It uses the **viewer's** timezone, not the author's, which differs from the author-timezone week in decision 1 after Prompt 1.
- **Adding approved-only here is one change:** a new optional filter `approvedOnly` in `ITimeLogsFilters`, one more condition in `buildWhere`, and the same condition for the removals clause. Rows, totals, groups, members and exports follow automatically because they all call `buildWhere`.

### 5. Everything that sums `task_work_log`
"Builder" means `time-logs-query-builder.ts`. Only the Time Logs page and its two exports use it. Function names were matched to `task_work_log` line numbers from `grep`, so treat the line numbers as approximate and re-check them when implementing. Effort is my estimate from the number of queries and how much shared code each report has.

| Report | File (function, lines) | Uses builder | Effort to add approved-only |
|---|---|---|---|
| Reports > Time Logs (rows, totals, groups, members) | `controllers/reporting/reporting-time-logs-controller.ts` and `time-logs-query-builder.ts` | yes | small (one filter in `buildWhere` and the removals clause) |
| Time Logs export (flat and grouped) | `controllers/reporting/time-logs-export.ts`, `time-logs-groups-export.ts` | yes | small (follows the builder) |
| Time Logs flat list and CSV (older, members report) | `controllers/reporting/reporting-members-controller.ts` (`getTimelogsFlat` :1231, `exportTimelogsFlatCSV` :1335, `getTimelogsFlatData` ~:1514, `exportTimeLogs` :585) | no | medium (own SQL and date clauses; or point it at the builder) |
| Members report: time per member, stats | `reporting-members-controller.ts` (`getMembers` :97 uses `task_work_log` at :246, :305, :314, `getTaskSelectorClause` :367, `memberTimeLogsData` :884, `getMemberProjectsData` :774, `getSingleMemberProjects` ~:1649) | no | medium |
| Members time sheets (allocation) | `controllers/reporting/reporting-allocation-controller.ts` (`getMemberTimeSheets` :457, `getProjectTimeSheets` :353, `getTotalTimeLogsByProject` :100, `getTotalTimeLogsByUser` :149, `getTimeLoggedByProjects` :33) and `reporting-allocation-controller-updated.ts` (`getMemberTimeSheets` :11) | no | medium to large (several queries, a duplicate "updated" version) |
| Projects time | `reporting-allocation-controller.ts` `getProjectTimeSheets`, `controllers/reporting/projects/reporting-projects-controller.ts` (`getProjectTimeLogs` :214) and `reporting-projects-export-controller.ts` (:187) | no | medium |
| Estimated vs actual | `reporting-allocation-controller.ts` `getEstimatedVsActual` (:903), `controllers/reporting-controller.ts` `getEstimatedVsActualTime` (:37) with `getDateRangeClause` (:92), `getEstimatedVsLogged` (:332), `getHoursLoggedForProject` (:1871) | no | medium (4 places, two date-clause helpers) |
| Time logged by projects (overview) | `reporting-controller.ts` `getTimeLoggesByProjects` (:125) | no | small |
| Reporting overview, project and member stats | `controllers/reporting/overview/reporting-overview-base.ts` (`getProjectStats` :131, `getTeamMemberStats` :392, `getMemberStats` :441) | no | small to medium |
| Reporting member insight and member projects | `reporting-controller.ts` (`getTeamMemberInsightData` :1555, `getProjectsOfMember` :1718, `getMembersWithOverDueTasks` :1188, `getTasksByProject` :1398, `getReportingMembersTasks` :1441, `getProjectsByTeam` :287, `getById` :380) | no | large (about 39 references in one 1,900-line file) |
| Overview, project and member exports | `reporting-controller.ts` (`getReportingTeamsExport` :508, `exportOverviewExcel`, `exportProjects` :1071, `exportMembers` :1774), `reporting-controller-base.ts` (`getProjectsByTeam` :439, `exportProjects` :729, `exportProjectsAll` :869), `models/reporting-export.ts` (`getProjectMembers` :56, `getMemberTasks` :101) | no | medium (these reuse the same sums, so fix the sources first) |
| All tasks report | `controllers/reporting/reporting-all-tasks-controller.ts` (`getTasksData` :425), `reporting-controller-base.ts` (`getAllTasks`, `getTasksPaginated`) | no | small |
| Team Lead reports | `controllers/team-lead-reports-controller.ts` (`getTeamTimeLogsSummary` :74, join at :110; `getTeamPerformanceStats` :331; `getMemberDetailedTimeLogs`); the `time_spent` is seconds but the column is called `total_time_minutes` | no | small to medium (two joins on `task_work_log`; the members come from the `team_lead_managed_members` view) |
| Team Lead views | `database/pg-migrations/1758412801000_create_team_lead_member_views.js`, `..803000_fix_team_lead_view_admin_condition.js` (`team_lead_member_stats` sums `time_spent`) | no | medium (view change needs a migration) |
| Project finance (tasks, breakdown, subtasks, export) | `controllers/project-finance-controller.ts` (`getTasks` :49, `getTaskBreakdown` :577, `getSubTasks` :750, `exportFinanceData` :1098; 14 references to `task_work_log` and 38 sums) | no | large |
| Finance reports (billable time, utilization, profitability, budgets, forecasts) | `controllers/finance-reports-controller.ts` (`getBillableTime` :438, `getUtilization` :555, `getProfitability` :709, `getBudgets` :161, `getForecasts` :880); comment at :46 says it aggregates `task_work_log` unrestricted | no | large |
| Portfolio finance overview | `controllers/finance-overview-controller.ts` (`buildPortfolioFinanceSql` :69) | no | medium |
| Rates used in cost | `shared/finance-rate.ts` | no | small (follows the sources) |
| Analytics dashboards: time report, utilization, budget tracking, project health | `services/reporting-analytics/time-report.service.ts` (`getTimeReportSeries` :214), `utilization.service.ts` (`getUtilizationSeries` :305), `budget-tracking.service.ts` (`getBudgetTrackingSeries` :250), `project-health.service.ts` (`getProjectHealthSeries` :303) | no | medium (4 services, series by date) |
| Workload and schedule | `controllers/project-workload/workload-gannt-controller.ts` (`getLogsFirstLastDates` :76, `getMembers` :286), `controllers/schedule/schedule-controller.ts` (:72, :177, :875), `schedule-v2/schedule-controller.ts` (`getMemberScheduleSummary` :792) | no | decide: these show logged vs planned and may stay "all time" |
| Project insights, overlogged tasks | `controllers/project-insights-controller.ts` (`getOverloggedTasksByProject` :321) and SQL `get_tasks_by_project_member` (`4_functions.sql:4303`, overlogged at :4356) | no | medium |
| SQL functions | `database/sql/4_functions.sql`: `get_project_overview_data` (:2810), `get_project_deadline_tasks` (:2612), `get_reporting_members_stats` (:3216), `get_reporting_member_recently_logged_tasks` (:3160), `get_reporting_projects_stats` (:3518), `get_single_task` (:3802), `get_tasks_by_project_member` (:4303) | no | large (each needs a new migration that re-creates the function) |
| Task and subtask totals | `controllers/task-work-log-controller.ts` (`getSubtasksTotalTimeSpent` :333, `getTimeLogs` :357, `getMyWeeklyBreakdown`), `controllers/sub-tasks-controller.ts` :41, `tasks-controller-v2.ts` :934, `socket.io/commands/on-get-task-subtasks-count.ts`, `on-time-estimation-change.ts` | no | decide: these are the live task totals, not reports. Keep as all time |
| Member insight and treemap | `controllers/team-members-controller.ts` (`getTeamMemberInsightData` :1892, `getProjectsByTeamMember` :1786, `getTeamMembersTreeMap` :1596, `exportAllMembers` :2135) | no | medium |
| My time and activity | `controllers/user-activity-logs-controller.ts` (`getTimeLoggedTasks` :113, `getTimeLoggedSummary` :163), `src/mcp/tools/get-my-time.ts`, `list-time-logs.ts`, `get-project-budget.ts` | no | decide: personal views, probably keep all time (member sees their own) |
| Custom reports | `controllers/custom-reports-controller.ts` (`runTaskReport` :258) | no | small |
| Task export | `services/task-export/task-export-data.ts` (`fetchTasksForExport` :112) | no | small |
| Client portal task list | `services/client-portal-v2/tasks.service.ts` (`TASK_SELECT` :50) | no | decide: clients see logged time on tasks |
| Not reports (checks and admin) | `services/daily-time-limit.service.ts`, `shared/timelog-backdate-restriction.ts`, `shared/timelog-project-date-restriction.ts`, `shared/task-work-log-access.ts`, `services/plan-recommendation-service.ts`, `controllers/admin-active-team-owners-controller.ts`, `admin-center-organization-controller.ts`, `user-analytics-service.ts`, `services/time-off/time-off-resolution.service.ts` | no | not needed (limits, access and internal stats must keep counting all time) |



### 6. Existing indexes on `task_work_log`
| Index | Columns | Source |
|---|---|---|
| `task_work_log_pk` | `id` | `database/sql/1_tables.sql:1506` |
| `idx_task_work_log_task` | `task_id` | `database/sql/indexes.sql:174`, `pg-migrations/1736899200000_performance_indexes.js` |
| `idx_task_work_log_task_id` | `task_id` (duplicate of the above) | `1737331200000_optimize_reporting_members_indexes.js` |
| `idx_task_work_log_user_created` | `user_id, created_at DESC` | `1737331200000_optimize_reporting_members_indexes.js` |
| `idx_task_work_log_user_created_at` | `user_id, created_at DESC` (duplicate of the above) | `1758499206000_team_lead_reports_perf_indexes.js` |
| `idx_task_work_log_user_task` | `user_id, task_id, created_at` | `1758412801000_create_team_lead_member_views.js` |
Removals table: `task_work_log_removals_user_idx (user_id, created_at)`, `_project_idx`, `_log_idx` (`1796400000000_track_time_log_changes.js`). There is no index on `created_at` alone, and none that carries a timesheet id. The foreign keys are `task_id` and `user_id`, both with cascade delete.

An approved-only filter should join through a **period range per user** so the existing `(user_id, created_at)` index is used. Proposal: the timesheet row stores `user_id`, `period_start` and `period_end` as instants, in the member's timezone at submit time, plus `status`. The condition is `EXISTS (SELECT 1 FROM timesheets ts WHERE ts.user_id = twl.user_id AND ts.status = 'approved' AND twl.created_at >= ts.period_start AND twl.created_at < ts.period_end)` with an index on `timesheets (user_id, period_start, period_end) WHERE status = 'approved'`. Keep the condition in one shared SQL fragment, for example `shared/approved-time-filter.ts`, so every report uses the same text. Needs a decision: a log in a week with no timesheet yet counts as not approved.

Counts of references to `task_work_log` per file, from `grep -c`: `reporting-controller.ts` 39, `task-work-log-controller.ts` 32, `team-members-controller.ts` 15, `project-finance-controller.ts` 14, `finance-reports-controller.ts` 11, `reporting-members-controller.ts` 10, `reporting-allocation-controller.ts` 10, the two projects controllers 9 each, `reporting-controller-base.ts` 6.

### Findings
- **Only 3 files use the builder.** All other reports build their own SQL, mostly with inline `SUM(twl.time_spent)` joins and their own date clauses.
- **No SQL view or function is shared.** Every report carries its own join, so the filter has to be added in each.
- **Two duplicate indexes** exist (`task_id`, and `user_id, created_at DESC`). They are harmless but worth a cleanup ticket.
- **Time units:** `time_spent` is seconds, but several aliases say minutes (`total_time_minutes`, `total_minutes_spent`). Do not copy the names.
- **Dates:** reports use the viewer's timezone (builder) or server date casts, and the Monday-based week elsewhere. Approved-only needs the timesheet's stored period, not a recomputed week.

### Proposed approach
1. Add `shared/approved-time-filter.ts`: one SQL fragment for "this log belongs to an approved timesheet", plus a setting reader (`timesheet_settings.reports_count_approved_only`, org level, default off).
2. Do the builder first (small), and the Time Logs page and exports follow.
3. Next, the analytics services and reporting allocation (members time, projects time, estimated vs actual), since those are the ones named in the spec.
4. Finance, SQL functions and the views are the large items. Treat them as a second phase, behind the same setting, and list which ones the first release covers.
5. When the setting is off the SQL must be byte-identical to today's (backward compatibility, Project rules 12).
6. Reports should show a banner "Approved time only" when the setting is on, because totals will no longer match the task totals.

### Gaps
1. Which reports the setting covers in the first release is not decided. The table marks "decide" for live task totals, workload and the client portal.
2. A log in a week with no timesheet counts as unapproved. Confirm, because a new org turning the setting on would see empty reports until weeks are approved.
3. Timers and edits: an approved week is locked, so approved totals only change on reopen. A reopen must remove the approved status at once.
4. The builder uses the viewer's timezone, the timesheet uses the member's. They disagree on the boundary days.
5. FR 3.2.21 (compliance report with per-person required hours) needs the required-hours calculation from Hours and leave, not only logged time.

### Decisions after Prompt 5
1. **Approved-only rules (setting on):**
   - Logs from before the org enabled approvals count as approved.
   - Exempt members and guests count as approved.
   - Any later week without an approved timesheet is unapproved. Inside the back window it shows as pending. After the back window it is excluded (FR 3.2.21).
2. **Release 1 scope:** approved-only applies to reports, report exports and report dashboards only. Task live totals, workload and allocation, the client portal, the task drawer, Time Entries and timers always show all time.
3. **Phasing:**
   - Phase 1: the query builder (Time Logs and its exports), members time, projects time, estimated vs actual, the overview export and Team Lead reports.
   - Phase 2: project finance, finance reports and the SQL functions.
   - Every filtered report shows the "Approved time only" label.
4. **Emails:** English only in v1. Copy lives in the Pug templates and the wrappers in `shared/email-notifications.ts`. Email i18n is a separate ticket.
5. **Email preferences:**
   - New timesheet email flags go in `notification_settings`.
   - Members can mute approval and reminder emails. Rejection emails always send.
   - The org email switch overrides everything.
6. **`timesheet-deadlines` job:**
   - Runs every 15 minutes, only when `ENABLE_EMAIL_CRONJOBS` is on, under an advisory lock.
   - It sends when a reminder is due and not yet sent, recorded as a durable `reminded` event in `timesheet_events`.
   - The member's timezone sets the submission deadline. The approver's timezone sets the digest.
7. **Storage and filter:**
   - `timesheets` stores `week_start` plus `period_start` and `period_end` as instants, worked out in the member's timezone when the row is created.
   - A partial index on `(user_id, period_start, period_end) WHERE status = 'approved'`.
   - One shared filter in `shared/approved-time-filter.ts`.
8. **Duplicate `task_work_log` indexes** (`task_id`, and `user_id, created_at DESC`): a separate cleanup ticket.

Points to settle when building (not decided above):
- `notification_settings` has one row per user **and team**. The new flags need a rule for a person in several teams (for example, any team row set to off mutes, or the flags are read from the active team).
- "The org email switch" is not an existing setting that I found. It needs a name and a place (likely `timesheet_settings`).
- "Logs before the org enabled approvals" needs an `approvals_enabled_at` timestamp in `timesheet_settings`, set when the plan or setting turns on. Backfill is not needed, because the filter compares `created_at` to that timestamp.
- The `reminded` event needs a unique key (timesheet or user and week, plus reminder type), so a restart cannot send twice.

### Which reports are filtered (after S13)

With `reports_approved_only` on. "Approved time only" comes with the pending hours and the Owner/Admin "Show all logged time" switch.

| Screen or output | State |
|---|---|
| Time Logs and its exports, members time, projects time, estimated vs actual, overview export, Team Lead reports (S12) | Approved time only |
| Project finance tab, task breakdown drawer, project finance export | Approved time only (S13) |
| Finance overview and its export, budgets, billable time, utilization, profitability, forecasts | Approved time only (S13) |
| Project Insights tab (and its PDF export) | Approved time only (S13) |
| Reports: Overview, Projects, Members, All tasks | All logged time (label) |
| Analytics: Time report, Utilization, Budget tracking, Project health | All logged time (label). Their exports and scheduled emails are not labelled |
| Task totals, workload and allocation, client portal, task drawer, Time Entries, timers | All logged time, by design, no label |
| Finance invoices and expenses, Planned vs actual, Portfolio dashboard | No logged time shown, no label |
| Custom report and Dashboard pages | Empty states today, no label |

SQL functions: `get_project_overview_data`, `get_project_deadline_tasks` and `get_tasks_by_project_member` take `_excluded_log_ids` and Project Insights passes it. `get_reporting_members_stats`, `get_reporting_member_recently_logged_tasks` and `get_reporting_projects_stats` take it, but no screen calls them, so nothing passes it. `get_single_task` is unchanged (task drawer).

Effect to tell users: with the setting on, recent weeks still waiting for approval are not costed, so forecast cost is lower and projected profit looks higher until they are approved.

## Gaps

How to read this section: every "Decisions after Prompt N" section above is final and overrides the PRD. Paths are under `worklenz-backend/` or `worklenz-frontend/` unless stated. Estimates are my own, in developer days, for one person doing the step with tests. They are rough.

### 1. PRD assumptions that are wrong or out of date
| # | PRD says | What exists | Reference | What to do |
|---|---|---|---|---|
| 1 | Required time reuses `organizations.working_hours` (Data model) | The live column is `organizations.hours_per_day`. `working_hours` is only read by one report. | `database/sql/1_tables.sql` ~643; `controllers/schedule-v2/schedule-controller.ts` `updateSettings`; `controllers/team-lead-reports-controller.ts:121,135` | Read `hours_per_day`. Decided (Prompt 2). |
| 2 | The capacity function in `20260114000000-capacity-calculation-function.sql` can be shared | That file is the old definition (`database/sql/migrations/`). The live one is in `database/pg-migrations/1796700001000_capacity_approved_only.js`. It takes a `team_member_id`, so it is per team, and it **subtracts** leave. A TypeScript copy of the holiday rule is in `shared/task-hours.ts:83`. | Hours and leave section | Write a new user-and-org service. Do not call the function. |
| 3 | FR-2 subtracts approved time off from required. FR-3 counts it as reported and says it is not also subtracted. | The two lines contradict each other. | PRD FR-2, FR-3 | Decision (Prompts 0 and 2): leave counts as reported only. Drop the setting "Count time off as reported" unless you want it kept. |
| 4 | Non-goal: "Leave requests and leave approval" | Both exist: `member_time_off.status` (pending, approved, rejected, cancelled), approve and reject routes, notifications, `TeamTimeOff.tsx`. A member's own leave starts as `pending`. | `database/pg-migrations/1796700000000_time_off_approval.js`; `controllers/schedule-v2/time-off-controller.ts:354`; `time-off-approval-controller.ts` | Use it. Only approved leave counts (Prompt 2). Pending shows greyed. |
| 5 | The week and the deadline job run in "the org's timezone" | No organization timezone exists. Timezone is `users.timezone_id` only. | `database/sql/1_tables.sql:1741`; Hours and leave section | Decided: member timezone for weeks and deadlines, approver timezone for the digest. |
| 6 | Admin and Owner approve "all"; fallback = all owners and admins | Roles are per team. | Roles and approvers section | Decided (Prompt 3): the Owner approves anyone; an Admin approves people who share a team where they are Admin; the fallback is the Owner plus the Admins of the person's teams. |
| 7 | API `GET/PUT /members/:teamMemberId/settings` and `.../approvers` (approvers are now `/approvers/:userId`, S8) | `team_member_id` is per team. Timesheets are per person per org, and `timesheet_member_settings` is keyed by `user_id`. | `database/sql/1_tables.sql:1667` (`team_members`) | Key these routes by user id (and org). |
| 8 | `timesheet_events` "feeds the existing activity log export" | The export is the **audit log**, not the activity log. Event types must be listed in `shared/audit-log-constants.ts` and in the frontend copy `worklenz-frontend/src/shared/audit-log-constants.ts`. Writes go through `logAuditEvent` in `services/audit-log.service.ts`. | `services/audit-log-export/` | Keep `timesheet_events` as its own history, and also call `logAuditEvent` for the main events. |
| 9 | Templates in `worklenz-email-templates/`, strings "in the backend locale files" | The folder is `worklenz-backend/worklenz-email-templates/` (Pug under `email-notifications/`). There are no backend locale files for email. | `shared/email-notifications.ts`; `shared/file-constants.ts` | Decided (Prompt 5): English only in v1. |
| 10 | Socket event `timesheet:updated` | Events are enum entries, mirrored in two files, and sent to the room `user:<id>`. | `socket.io/events.ts:149-150`; `worklenz-frontend/src/shared/socket-events.ts:149-150`; `services/time-off/time-off-notifications.service.ts` `publishTimeOffChange` | Add `TIMESHEET_UPDATED` to both enums. Copy `publishTimeOffChange`. |
| 11 | "`time_logging` and `live_timer` sit at Pro", so the ladder is Free, Pro, Business | They are in the registry, but nothing reads them, so time logging is not gated today. | `shared/entitlements/feature-registry.ts:73-74` | Decided: gate only `timesheet_approvals` (`business({ alwaysEnforce: true })`, helper at :23). Also add the key to the frontend `LEGACY_BUSINESS_FEATURES` (`worklenz-frontend/src/utils/subscription-utils.ts:92`). |
| 12 | Home sidebar item shown "when the feature is on" | The nav registry cannot read an org setting. It only hides by guest or by Owner/Admin. | `worklenz-frontend/src/features/navigation/nav-registry.tsx`, `resolveNavState.ts:21-22` | Decided (Prompt 4): `GET /api/v1/timesheets/me/capabilities` and `useTimesheetRole()`. |
| 13 | Write guard in "create, update, delete and split handlers" | Six controller functions write logs (create, update, deleteById, updateTimeEntry, deleteTimeEntry, splitTimeEntry). Also timer start and stop, the Jira import, and cascade deletes. | Time logging section, "Places a week-lock check must go" | Use that list, not the PRD's four. |
| 14 | `assertWeekEditable(userId, teamId, date)` | A log has no date column, only `created_at`. The check is per user and org, so `teamId` is not needed. | `database/sql/1_tables.sql` (`task_work_log`) | Signature `(userId, orgId, instant)`, using the week helper. |
| 15 | `approvedOnly` in the query builder, wired into all reports including finance, "joins `timesheets` on member and week" | Only three files use the builder. Every other report has its own SQL. A per-row week join is expensive. | Reports section | Decided (Prompt 5): period range join, partial index, two phases. |
| 16 | FR-7: cells edit "through the existing time-log APIs" | These APIs work across teams only by switching `users.active_team`, and can be refused during a manual team switch. See risk R2. | `middlewares/verify-task-access.ts:126-182`; `controllers/teams-controller.ts:120` | Decided (Prompt 6, decision 3): a new cells endpoint that does not switch the team. |
| 17 | FR-12: forward weeks allow planned leave | The leave UI exists (`worklenz-frontend/src/components/schedule/task-timeline/TimeOffCalendar.tsx`) but a member's request is `pending` until an Owner or Admin approves it. Team Leads cannot approve leave. | `shared/team-permissions.ts`; `time-off-controller.ts:93-95` | Decided (Prompt 6, decision 4). |
| 18 | FE-1 "Redux slice" | RTK Query is the better fit. | `worklenz-frontend/src/api/schedule/scheduleApi.ts` | Decided (Prompt 4 and the UI section). |
| 19 | The migration is "one file" | node-pg-migrate JS files named by timestamp. The latest is `1796700003000_time_off_resolution_assignment_owner.js`, so the new one must sort after it. | `database/pg-migrations/` | Use a larger timestamp. |
| 20 | `organization_id` is always available | `teams.organization_id` is nullable (no `NOT NULL`). A team without an org has no timesheet owner. | `database/sql/1_tables.sql:1906` | The week service returns "no timesheet" for such a team, and the migration should check for orphans. |
| 21 | Pricing row "Business or Pro add-on" | Business only. | Prompt 0 decision 7 | Ignore the add-on text. |
| 22 | Permissions table: Admin "Yes, all"; Team Lead reopens "within the back window" | Overridden by the roles decisions. | Decisions after Prompt 3 | Use the decisions. |
| 23 | Reject or reopen of an approved week "inside the back window" is an open question (PRD line 314) | Not answered in any decision. | PRD Open questions | Question 2. |

### 2. BRD requirements (FR 3.1.1 to 3.2.21)
Status: **covered** (PRD has it and no decision changes it), **changed** (a decision changes it), **decide** (a question is open).

| FR | BRD requirement | PRD | Status |
|---|---|---|---|
| 3.1.1 | "My Timesheet" in the Home sidebar for all members | FR-6 | covered. Needs the capabilities endpoint (row 12). Guests excluded (Prompt 3). |
| 3.1.2 (a) | A "Timesheet Submission" view generated every Saturday morning | FR-1 (lazy row) | covered. The approver queue must list members **without** a row, so it is built from members, not from rows (BE-7). |
| 3.1.2 (b) | Required, Reported, Available definitions; 40 hrs less 8 per public holiday | FR-2 to FR-4 | **changed**: target = `hours_per_day` × working days, holidays reduce required, leave counts as reported (Prompts 0 and 2). |
| 3.1.2 (c) | Submit only when Available is exactly 0 | FR-5 | **changed, and a deviation from the BRD**: Prompt 0 lets a member submit when reported is at or below required, and blocks only above required. Strict submit (exactly the required hours) stays an org setting, default off. The client must sign off, or QA-4 against the BRD will fail. See R6 and question 1. |
| 3.1.3 | Open status | FR-8 | covered |
| 3.1.4 | Submitted status, Submit disabled | FR-8 to FR-10 | covered (recall is an addition) |
| 3.1.5 | Approved status, Submit disabled | FR-11 | covered |
| 3.1.6 | Rejected status, resubmit enabled | FR-8 | changed: banner with approver, time, reason; button says Resubmit (Prompt 0). |
| 3.1.7 | Visible to assigned approvers | FR-15 | covered |
| 3.1.8 | Email to the approver on submit | Notifications | covered |
| 3.1.9 | Global admin switch for emails | `email_enabled` | changed: the org switch overrides everything (Prompt 5). |
| 3.1.10 | Submit email text | Notifications | covered (English, Pug) |
| 3.1.11 | Submission deadline Friday midnight | settings | changed: member timezone (Prompt 2). The PRD stores "Friday 23:59". Confirm. |
| 3.1.12 | Member reminder after the deadline; unsubmitted shown in the approver list | FR-16, job | covered. Job per Prompt 5. |
| 3.1.13 | Reminder email text | Notifications | covered |
| 3.1.14 | Back 3 weeks, submit unsubmitted weeks | FR-12 | covered (setting) |
| 3.1.15 | Forward 3 weeks, record planned leave | FR-12 | **decided**: leave starts pending (Prompt 6, decision 4). |
| 3.2.1 | Team Lead is the mandatory approver | FR-13 | changed: two Team Leads are both mandatory, first decision wins (Prompt 3). |
| 3.2.2 | Team Lead adds optional approvers | FR-14 | covered. `timesheet_approvers` is new. |
| 3.2.3 | Max 3, configurable | FR-14 | covered |
| 3.2.4 | Mandatory approver removes optional approvers | FR-14 | covered |
| 3.2.5 | All assigned approvers see it; first decision wins; others see the update | FR-15 | covered. Needs the `version` check (409 with who decided first). |
| 3.2.6 | Visible under "My Timesheet" | FR-16 | covered (Approvals tab) |
| 3.2.7 | Awaiting status shown as "Submitted" | FR-8 | covered |
| 3.2.8 | Reject stays enabled after approve | FR-18 | **decided**: inside the back window only; reopen at any age (Prompt 6, decision 2). |
| 3.2.9 | Comment box on reject | FR-17 | covered |
| 3.2.10 and 3.2.11 | Rejection email with the reason | Notifications | changed: rejection emails always send (Prompt 5). |
| 3.2.12 and 3.2.13 | Approver can send reminders | FR-20 | covered (once per member per day) |
| 3.2.14 | Select a member row "from the Overview Dashboard" | FR-19 | **decided**: the Approvals tab queue (Prompt 6, decision 5). |
| 3.2.15 | Day by day, Saturday to Friday, with daily totals | FR-19 | covered. Reading other teams' entries needs a new read path (R2, R11). |
| 3.2.16 | Reports and timesheet dashboards use only approved timesheets | Reporting impact | changed: setting, phases and scope (Prompt 5). The BRD is unconditional; the client sets it on. |
| 3.2.17 | Approvers act before Monday midnight | settings | changed: approver timezone (Prompt 2). |
| 3.2.18 and 3.2.19 | Reminder and digest to approvers after the deadline | job | covered (job per Prompt 5) |
| 3.2.20 | Approvers go back 3 weeks | FR-21 | covered |
| 3.2.21 | Exclude weeks unsubmitted, unapproved or rejected beyond the 3-week period | Reporting impact | changed (Prompt 5 decision 1). Rolling rule: a week is excluded once `week_start < current week start − back_weeks × 7 days`. State it in code and tests. |

Added by the PRD but not in the BRD: recall, strict submit as a setting, individual entry panel, bulk entry, compliance report, exemptions, part-time overrides. The BRD sections beyond 3.2 (access levels, non-billable projects, master data, adoption) are out of scope (PRD line 316).

### 3. Risks
| # | Risk | Where it comes from | Mitigation and tests |
|---|---|---|---|
| R1 | **Dating logs by timezone.** A log has no date, only `created_at`, so the day depends on a timezone. | `controllers/task-work-log-controller.ts:111` (`buildUserTimezoneDateCondition`); Monday-based `date_trunc('week')` at :121 and :1415; `time-logs-query-builder.ts` uses the **viewer's** timezone; the browser splits overnight entries at its own midnight (`worklenz-frontend/src/utils/timeUtils.ts:95`); a user with no timezone (`timezone_missing`) falls back to UTC in the digests. | One week helper using the author's timezone and `week_start_day` (Prompt 1). Store `period_start` and `period_end` on the timesheet when the row is created (Prompt 5). Tests: log at 23:30 and 00:30 local; UTC+5:30 and UTC−8; a DST week of 167 and 169 hours; member changes timezone mid-week; no timezone set. |
| R2 | **People in several teams.** Writes and reads are team-scoped. | The task-access middleware switches `users.active_team` to the task's team (`middlewares/verify-task-access.ts:126-182`) and refuses while a manual team switch is active (15 seconds, `controllers/teams-controller.ts:120`). `shared/task-work-log-access.ts:71` denies manage rights for a log in another team. The builder filters `p.team_id = $team` (`time-logs-query-builder.ts` `buildWhere`). Notifications are stored per `team_id`. | A grid that saves cells in two teams flips the active team on every save and can return 403. Decided (Prompt 6, decision 3): `PUT /my/:week/cells` resolves the team from the task and never changes the active team. Also write an org-wide read path for the grid and for approvers. Tests: a user in two teams saves cells in both, the active team afterwards, and a refusal during a manual switch. |
| R3 | **Leave stored per team.** | `member_time_off.team_member_id`; overlap check per member (`time-off-controller.ts` `findOverlap`). | Larger value per day across the person's team members (Prompt 2). Tests: same day in two teams counts once; partial 4h and a full day counts the larger; pending is not counted. Also: leave approved or cancelled **after** a week is submitted changes reported time, so snapshot required and reported on submit and on decision (PRD table) and show the difference. |
| R4 | **Timers crossing a week boundary.** | A timer row is dated at its start (`socket.io/commands/on-task-timer-stop.ts:138`, `created_at = start_time`). It is not split at midnight or at the week end. Stop skips the backdate and project-date checks. | Lock by start date, no timer start in a locked week, submit blocked while a timer runs in that week, 409 with "save to today" on stop (Prompt 1). Tests: start Friday 23:00 and stop Saturday 02:00; a timer running when an approver decides; two devices with one timer. |
| R5 | **Self-approval and the only admin.** | PRD Permissions: nobody approves their own week, except the only owner and admin, who is auto-approved. | Rule in `getApprovers` and `canApprove` (Roles and approvers). Event `auto_approved` with the reason. Tests: sole owner; owner plus one admin in another team; Team Lead who is also an optional approver; owner reopens their own week (question 6). |
| R6 | **The "40 hrs or less" submit rule.** | Prompt 0 decision 3, `subState()` in the demo. | (a) A week above the required hours can never be submitted, so overtime is stuck (question 1). (b) Required can drop after submit (a holiday is added) or reported can rise (leave approved later), so a submitted week can end up over the limit. Snapshot at submit and do not recheck. (c) Compare whole seconds, not hours with decimals (7.5-hour day, 37.5 hours). (d) Zero reported with required above zero stays blocked ("Log some time first", demo). Tests: exactly equal, one second over, one second under, 7.5-hour day, holiday added after submit, strict submit on. |
| R7 | **Write-path coverage.** A missed write path silently changes an approved week. | 13 places in the Time logging list. | One shared helper, and a test that lists every route in `routes/apis/task-work-log-api-router.ts` and expects a 409 on a locked week. |
| R8 | **Cost on the write path.** Every log write adds a timesheet lookup. | New. | Skip the lookup when approvals are off (no extra query, tested). The unique key `(user_id, organization_id, week_start)` is the index. |
| R9 | **Role checks.** `session.is_admin` is true for Team Leads. | `database/sql/4_functions.sql:5424` | Project rules, rule 14. Test that a Team Lead is not an admin approver. |
| R10 | **Reports no longer match task totals** when approved-only is on. | Reports section | Label on every filtered report (Prompt 5). Reconciliation test (QA-3). |
| R11 | **Approvers read other teams' entries.** | PRD Open questions (decided 16 Dec): approvers see all entries including other teams' projects. | A read path that skips project access checks, limited to the week detail and to approvers. Test that a non-approver cannot call it. |
| R12 | **Notification flags per team.** `notification_settings` has one row per user and team. | `database/sql/1_tables.sql:554` | Decide the rule when building S10 (see Reports, "Points to settle"). |

### 4. Corrected build plan
Each step can be merged and tested alone. Steps run in order unless a dependency says otherwise. **Definition of done for every step:** unit and integration tests pass, feature off means no change in behaviour, loading, empty and error states, light and dark theme, i18n with `defaultValue`, `graphify update .`. Settings are read through one `getTimesheetSettings(orgId)` helper with defaults from S1, so S2 to S8 need no settings screen. Until S9, tests and developers set values in the database.

| Step | Scope | PRD tasks | Depends on | Days (BE / FE) |
|---|---|---|---|---|
| S1 | Migration and feature key | BE-1, BE-2 | none | 2 / 0 |
| S2 | Week service | BE-3, QA-1 | S1 | 4 / 0 |
| S3a | Extract the time-log write service (Prompt 6) | new | S1 | 2 / 0 |
| S3 | Write guard (inside the service) | BE-5, part of QA-2 | S2, S3a | 3 / 0 |
| S4 | Member APIs and capabilities | BE-6 | S2, S3 | 3 / 0 |
| S4b | Cell save endpoint (Prompt 6) | new | S3a, S3, S4 | 1.5 / 0 |
| S5a | My week UI: route, nav, capabilities hook, week navigator, summary cards | FE-1, FE-2 | S4 | 0 / 3 |
| S5b | My week UI: grid and cell saves | FE-3 | S5a, S4b | 0 / 4.5 |
| S5c | My week UI: submit, recall, rejected banner, locked states | FE-4 | S5b | 0 / 2.5 |
| S5d | Individual entry side panel (optional) | FE-11 | S5b | 0 / 1.5 |
| S6 | Approver resolution and approver APIs | BE-4, BE-7, BE-9 (writes), QA-2 | S4 | 5 / 0 |
| S7 | Approvals UI | FE-5, FE-6 (queue and detail) | S6 | 0 / 4 |
| S8 | Optional approvers | BE-8 (approvers), FE-6 (manage approvers) | S6, S7 | 1 / 2 |
| S9 | Settings | BE-8 (settings), FE-7, FE-8 | S1 (any time after), S8 for the member table | 1.5 / 3 |
| S10 | Notifications and events | BE-9 (audit), BE-10, BE-12, BE-15 | S6 | 4.5 / 0 |
| S11 | `timesheet-deadlines` job | BE-11 | S10 | 2 / 0 |
| S12 | Reports phase 1 and compliance | BE-13 (phase 1), BE-14, FE-9, QA-3 | S6 | 5.5 / 2.5 |
| S13 | Reports phase 2 | BE-13 (phase 2) | S12 | 6 / 0.5 |
| Deferred | Bulk entry | BE-16, FE-12 | S5b | 2 / 2.5 |
| After | Client pass and rollout | QA-4, REL-1 to REL-3 | all above | as in the PRD |

**Totals (updated by Prompt 6):** backend 41 days, frontend 22 days (63 days, not counting the deferred bulk entry or the optional side panel). The PRD says about 26 plus 25 (51 days), including bulk entry (BE-16 2, FE-12 2.5) and individual entry (FE-11 2.5). Without those three, the PRD is 24 plus 20 = 44 days, so the plan is about 19 days longer. The extra time is in the week service (S2, cross-team and timezone), the write guard (S3, 13 sites), approver rules (S6), the audit and notification work (S10), and reports phase 2 (S13).

**Status: complete.** S1 to S13 are built. The optional S5d side panel and the deferred bulk entry are not steps of their own; what is still open is under "Open after S13".

#### Steps and acceptance tests

**S1. Migration and feature key**
- Create `timesheet_settings` (with `week_start_day`, `approvals_enabled_at`, `email_enabled` and the other PRD columns), `timesheet_member_settings` (user and org), `timesheet_approvers` (user ids, max enforced in the service), `timesheets` (`week_start`, `period_start`, `period_end`, status, snapshots, `version`), `timesheet_events` (unique key for the reminded event), the status enum, the new `notification_settings` flags, and the partial index on `(user_id, period_start, period_end) WHERE status = 'approved'`.
- Register `timesheet_approvals: business({ alwaysEnforce: true })` and add it to the frontend `LEGACY_BUSINESS_FEATURES`.
- Acceptance tests:
  1. The migration runs up and down twice with no error, and the file sorts after `1796700003000`.
  2. Inserting two timesheets for the same user, org and week fails (unique).
  3. `EXPLAIN` of the approved-time query uses the partial index.
  4. A Pro session gets 403 on a gated route and a Business session gets 200. A self-hosted Business install is allowed.
  5. A team without `organization_id` creates no row.
  6. No existing test changes result.

**S2. Week service**
- `getUserWeekHours(userId, orgId, weekStart)` returns the week's days, `periodStart`, `periodEnd`, required, logged, leave, pending leave, reported, holidays and the exempt flag. It creates the `timesheets` row lazily and uses `week_start_day` and the member's timezone. Share the holiday rule with `shared/task-hours.ts`.
- Acceptance tests:
  1. Saturday to Friday week in UTC+5:30, UTC−8 and UTC; a log at 23:30 local belongs to Friday.
  2. A DST week has 167 and 169 hours with correct boundaries.
  3. Target = `hours_per_day` × working days (8 × 5 = 40); with one holiday 32; a holiday on a non-working day changes nothing; recurring holidays match.
  4. A per-member override replaces the target; holidays still reduce it.
  5. Leave in two teams on the same day counts once (larger value); partial leave counts as its hours; pending leave is not counted and is listed.
  6. Logs from all of the person's teams in the org are counted; another org's logs are not.
  7. A user without a timezone gets `TIMESHEET_DEFAULT_TZ` (default UTC) and the flag is returned. A timezone change applies from the next week and does not rewrite stored periods (Prompt 6, decision 7).
  8. An exempt member, and a guest in every active team, return no timesheet.
  9. A second call returns the same row (no duplicate).

**S3a. Extract the time-log write service (added by Prompt 6)**
- Move the create, update, delete and split logic out of `controllers/task-work-log-controller.ts` into `services/task-work-log.service.ts`. The functions take the user, the task and the team explicitly and run the same backdate, project-date and daily-limit checks. Controllers, the timer stop and the Jira import call the service. No behaviour change.
- Acceptance tests:
  1. Every existing time-log test passes unchanged.
  2. The response bodies and status codes of the five routes are identical before and after (snapshot test).
  3. The service can be called with a team that is not the session team and never reads or writes `users.active_team`.
  4. The timer stop path produces the same row as before.

**S3. Write guard (inside the S3a service)**
- `assertWeekEditable(userId, orgId, instant)` called in the six controller functions, timer start and stop, and the Jira import (skips locked weeks). Cascade deletes are allowed and write a `logs_deleted` event. The 409 body has code `TIMESHEET_LOCKED`.
- Acceptance tests:
  1. For every write route in `task-work-log-api-router.ts` and the two timer socket commands, a Submitted week returns 409, and an Approved week returns 409 when locking is on.
  2. Open and Rejected weeks accept writes.
  3. Exempt members are never locked.
  4. With approvals off, no timesheet query runs (count queries in a spy) and behaviour is unchanged.
  5. A timer started in a locked week is refused. A timer stopped into a locked week returns 409 with a "save to today" option; choosing it saves on today's open week.
  6. The Jira import skips entries in a locked week and reports the count.
  7. Deleting a task writes `logs_deleted`.
  8. The check runs before the daily-limit check.

**S4. Member APIs and capabilities**
- `GET /api/v1/timesheets/my?week=`, `POST /my/:week/submit`, `POST /my/:week/recall`, `GET /me/capabilities` (paths as built; the `/me` week path in the first draft became `/my`) returning `{ hasTimesheet, isApprover, canManageApprovers, isOrgAdmin, approvalsLocked }`. Submit enforces the rule: reported above required is blocked, zero reported with required above zero is blocked, strict submit requires exactly the required hours. Events are written in the same transaction.
- Acceptance tests:
  1. Submit at exactly required and below required succeed with strict off; one second above required returns 422; zero reported returns 422.
  2. With strict on, only exactly required succeeds.
  3. Back and forward windows: a week outside the window returns 400 `WEEK_OUT_OF_RANGE` (Prompt 6 follow-up, replaces 403); forward weeks cannot be submitted (422 `FUTURE_WEEK`).
  4. A stale `version` returns 409 `STALE_VERSION`. `version` is optional on submit and recall in S4. **It becomes required on approve, reject and reopen in S6**, where two approvers can race.
  5. Recall works only while Submitted; Approved cannot be recalled.
  6. A timer running in the week blocks submit.
  7. Guests and exempt members get `hasTimesheet: false`.
  8. A Pro org gets `approvalsLocked: true` and the approvals routes return 403.
  9. Capabilities are correct for a Team Lead with reports, an optional approver, an admin of one team, and the Owner.

**S4b. Cell save endpoint (added by Prompt 6)**
- `PUT /api/v1/timesheets/my/:week/cells` takes `{ taskId, date, seconds }` (or a list of them). For each cell it resolves the team from the task, checks the person may log on that task, and calls the S3a service with the S3 week lock. Create, adjust the latest entry, or delete, as in FR-7. Per-cell errors are returned. It never changes `users.active_team`.
- **Cell save rules** (per task and day, for the signed-in member). All of them go through the S3a service functions (`createTimeLogs`, `updateTimeLog`, `deleteTimeLog` in `services/task-work-log.service.ts`) and so through the S3 week guard; the access check is `checkTimeLogAccess` and the date rules are `checkTimeLogDates` (`services/task-work-log-checks.service.ts`).
  - Empty day, a value is entered: create one log for that day.
  - One log on that day: update it to the value.
  - Several logs on that day: change the newest log by the difference (new total minus current total). If the newest log would end at 0 or less, return 422 `CELL_HAS_MULTIPLE_ENTRIES` with the message "This day has several entries. Edit them individually." and change nothing.
  - Cell cleared: delete all of that task's logs on that day.
- Acceptance tests:
  1. A cell on a task in team A and a cell on a task in team B both save in one call; `users.active_team` is the same before and after.
  2. During a manual team switch (15 seconds), saves still succeed.
  3. A user who is not a member of the task's team gets a per-cell 403.
  4. Backdate, project-date and daily-limit errors come back on the right cell.
  5. A Submitted week, or an Approved locked week, returns `TIMESHEET_LOCKED` for every cell.
  6. Empty value deletes the entries for that task and day; a changed value adjusts the latest entry; a new value creates one.
  7. The saved week's totals equal the S2 numbers.
  8. A guest, an exempt member and a Pro org (feature off) cannot call it.

**S5a. My week UI: shell**
- Nav item, `?tab=` tabs (My week, Approvals, Approvers, Reports), `useTimesheetRole()` (reads only the capabilities endpoint), `isTeamLead()` next to `getSessionRoleName`, week navigator limited by the window settings, Required, Reported and Available cards.
- Acceptance tests:
  1. The item shows for a member and for a user with a customised rail order, and not for a guest or an exempt member (the first build check from Prompt 4, decision 6).
  2. Tabs show or hide by capability only.
  3. The navigator shows a Saturday to Friday label and disables at the window limits.
  4. Loading, empty and error states.
  5. Keyboard use and an accessibility check (RTL).

**S5b. My week UI: grid**
- AntD `Table` with `InputNumber` cells, a Leave row (approved, pending greyed), holiday marks on the day header, day and week totals. Cells save through `PUT /api/v1/timesheets/my/:week/cells` (Prompt 6; this replaces Prompt 4, decision 1).
- Acceptance tests:
  1. Typing a number in an empty cell creates one log; changing it adjusts; clearing deletes.
  2. A cell with several entries is read-only with a link to the entries.
  3. A locked week disables the cells.
  4. A failed save (409, daily limit, backdate) shows the error on that cell and keeps the typed value.
  5. A task from another team saves through `PUT /my/:week/cells` and `users.active_team` is unchanged (Prompt 6, decision 3).
  6. Totals match the S2 numbers for the same week.

**S5c. My week UI: submit and states**
- Submit with a note, the disabled state with the reason ("X of Y hrs"), Resubmit, recall, the rejected banner (approver, time, reason), read-only states, and `TIMESHEET_LOCKED` handling in the task drawer and timers.
- Acceptance tests:
  1. Each status shows the right button and text.
  2. Over the limit shows why Submit is disabled.
  3. A rejected week unlocks and shows the banner and a count on the My week tab.
  4. A 409 from a write in the task drawer shows the locked message.
  5. A timer started in a locked week shows the refusal.

**S6. Approver resolution and approver APIs**
- `getApprovers` and `canApprove` (Roles and approvers), `GET /approvals`, `GET /:id`, approve, reject (reason required), bulk approve (short weeks confirmed), reopen (admin, with reason), remind (once per member per day), the version check with a 409 naming who decided first, auto-approval for the only owner or admin.
- Acceptance tests:
  1. Nobody approves their own week.
  2. Two Team Leads: either can decide; the second gets 409 with who and when.
  3. No Team Lead: the Owner and the Admins of the person's teams can approve; an Admin of an unrelated team cannot.
  4. The Owner approves anyone in the org; a Team Lead is not treated as an admin.
  5. The queue always lists members who have not submitted, with or without a row: before the deadline they show "due {date}", after it they show as overdue. The queue creates no rows.
  6. Reject needs a reason; bulk reject does not exist.
  7. Approving a short week (available above 0) needs `confirmShort: true`, on approve and on bulk approve. Without it that item returns 422 `SHORT_NEEDS_CONFIRM` with `missingSeconds` and is not approved; the other items are. With it the week is approved and the event records `short: true`.
  8. Rejecting an approved week works inside the back window and returns 403 after it; an Owner or Admin can reopen at any age with a reason (Prompt 6, decision 2).
  9. A reminder twice on the same day returns "sent already".
  10. A non-approver cannot read another person's week detail.
  11. Auto-approval happens only when `getApprovers` returns nobody else, writes the event `auto_approved`, and that person can reopen their own auto-approved week; nobody else can reopen their own week (decision 6).

**S7. Approvals UI**
- Approvals tab modelled on `TeamTimeOff.tsx`: filter chips with counts, queue table including not-submitted rows, bulk approve, remind, week detail by day and by task (other teams included), approve, reject with reason, reopen, timeline, and a conflict banner when someone decided first.
- Acceptance tests:
  1. The tab shows only for approvers and opens on "pending".
  2. Short weeks are marked clearly and bulk approve asks for confirmation.
  3. Reject cannot be sent without a reason.
  4. A 409 shows who decided and when, and refreshes the row.
  5. Detail shows Saturday to Friday with daily totals and other teams' tasks.
  6. States, theme and accessibility.

**S8. Optional approvers**
- `GET /approvers?teamId=`, `POST /approvers/:userId { approverUserId }`, `DELETE /approvers/:userId/:approverUserId` (limit from settings, 422 `MAX_OPTIONAL_APPROVERS`), and the Approvers tab. Business-gated.
- Who manages: the organization Owner, for everyone in the organization; an Admin, for members they share a team with; a Team Lead, for direct reports only. Nobody manages their own approvers.
- Who can be added: by an Owner or Admin, any active non-guest of the organization; by a Team Lead, only someone who shares at least one team with the member (an approver sees the whole week, other teams included). Never the member, a guest or the member's Team Lead. `GET` returns the eligible people under the same rule; anyone else is 422 `APPROVER_NOT_ELIGIBLE`.
- Acceptance tests:
  1. Add up to the limit; the next add returns 422.
  2. A Team Lead manages only their reports; a member cannot manage anyone.
  3. The subject cannot be their own optional approver (database check).
  4. A removed approver loses access to the person's weeks at once.
  5. A Team Lead adds a same-team person; a person from another team only is 422. An admin adds anyone.
  5. Duplicates are ignored.

**S9. Settings**
- `GET/PUT /settings`, member overrides and exemptions, Admin Center > Settings > Timesheets (`AdminCenterGuard` plus a server validator), a link from My Timesheet for admins, and the locked preview on Pro.
- Acceptance tests:
  1. Only Owner and Admin can read or write; a Team Lead gets 403.
  2. Validation: week start 0 to 6, windows 0 to 12, optional approvers 0 to 10, hours above 0.
  3. Turning approvals on stores `approvals_enabled_at`; the week containing that date is the first timesheet week and earlier weeks count as approved (Prompt 6, decision 8).
  4. A Pro org sees the locked preview and the PUT returns 403.
  5. Changing the week start affects only weeks that have no row yet.
  6. Exempt and override are applied by S2.

**S10. Notifications and events**
- In-app and email for submit, reject, approve, reopen, member reminder and approver digest (Pug, English); flags in `notification_settings`; the org email switch; the `TIMESHEET_UPDATED` socket event; audit-log events in both catalogues; analytics events.
- Acceptance tests:
  1. Each action creates the expected in-app row and room event.
  2. With the org email switch off, no email is sent and in-app still is.
  3. A muted member gets no approval or reminder email, but always gets the rejection email.
  4. The decider is never notified of their own decision.
  5. A failed notification never fails the request.
  6. The audit log export contains the events.

**S11. `timesheet-deadlines` job**
- Every 15 minutes, only when `ENABLE_EMAIL_CRONJOBS` is on, under an advisory lock; sends when due and not yet sent, recorded as a `reminded` event with a unique key; member timezone for the submission deadline, approver timezone for the digest.
- Acceptance tests:
  1. Two overlapping runs send once (lock held).
  2. A restart after a send does not send again (unique event).
  3. A tick missed for an hour still sends the reminder on the next tick.
  4. A deadline in UTC+5:30 and in UTC−8 fires at the right local time; a member without a timezone uses `TIMESHEET_DEFAULT_TZ`.
  5. Exempt members, guests and approved weeks get nothing.
  6. The digest lists only that approver's pending weeks.

**S12. Reports phase 1 and compliance**
- `shared/approved-time-filter.ts`, the setting `reports_approved_only`, the Time Logs builder and exports, members time, projects time, estimated vs actual, the overview export, Team Lead reports, the "Approved time only" label with a pending-hours count and a view-all switch, and the Timesheet compliance report.
- Acceptance tests:
  1. Setting off: the generated SQL for every touched report is identical to today's (snapshot test).
  2. Setting on: totals equal the sum of approved weeks (QA-3).
  3. Logs before `approvals_enabled_at`, exempt members and guests count as approved.
  4. A later week without an approved timesheet is excluded after the back window and shown as pending inside it.
  5. Live task totals, workload, Time Entries and timers are unchanged.
  6. The label shows on every filtered report and export.
  7. Compliance counts (on time, late, missing, approved, rejected) match fixtures and use each person's required hours, not 40.

**S13. Reports phase 2**
- Project finance, finance reports and the SQL functions listed in the Reports section, behind the same setting.
- While `reports_approved_only` is on, the reports that stay unfiltered (Members report, reporting overview stats, analytics dashboards) show a small "All logged time" label.
- Acceptance tests:
  1. Setting off: results are identical to today's for every touched query.
  2. Setting on: finance totals use approved time only and match the S12 totals for the same range.
  3. Each SQL function change is a reversible migration.
  4. The label shows on the finance pages and exports.
  5. With the setting on, each unfiltered report shows "All logged time"; with it off, none does.

#### PRD tasks: keep, change, reuse or drop
| Task | PRD days | Verdict | Corrected | Reuse or note |
|---|---|---|---|---|
| BE-1 | 1.5 | keep, bigger (adds approvals date, flags, period columns) | in S1 (2) | pattern: `1796700000000_time_off_approval.js` |
| BE-2 | 0.5 | keep, plus the frontend key | in S1 | `feature-registry.ts:23` |
| BE-3 | 3 | keep, bigger | S2 (4) | `shared/task-hours.ts:83`; do not call the capacity function |
| BE-4 | 1.5 | keep, bigger (shared-team Admin rule) | S6 | `getActorContext` pattern in `time-off-controller.ts:107` |
| BE-5 | 1.5 | keep, bigger (13 sites, timers, import) | S3 (3) | list in the Time logging section |
| BE-6 | 2 | keep, plus capabilities | S4 (3) | |
| BE-7 | 3 | keep, bigger (cross-team read, auto-approval) | S6 (5 with BE-4) | `publishTimeOffChange` |
| BE-8 | 1.5 | keep | S8 (1) and S9 (1.5) | admin center settings page |
| BE-9 | 1 | keep, split | S6 (writes) and S10 (audit log) | `logAuditEvent` |
| BE-10 | 2 | keep, bigger (flags, org switch) | S10 (4.5 with BE-9, 12, 15) | `time-off-notifications.service.ts` |
| BE-11 | 1.5 | keep, bigger | S11 (2) | `digest-scheduler.ts` |
| BE-12 | 0.5 | keep | S10 | `IO.emitToRoom` |
| BE-13 | 3 | keep, split in two phases | S12 and S13 | builder first |
| BE-14 | 1.5 | keep | S12 | |
| BE-15 | 0.5 | keep | S10 | |
| BE-16 | 2 | **defer** (not in the BRD) | after S5c | |
| FE-1 | 1 | keep, reuse | S5a | `nav-registry.tsx` |
| FE-2 | 2 | keep, bigger (custom week navigator) | S5a (3 with FE-1) | no Saturday week picker exists |
| FE-3 | 4 | keep, bigger | S5b (4.5) | AntD Table and InputNumber |
| FE-4 | 1.5 | keep, bigger | S5c (2.5) | |
| FE-5 | 2.5 | keep, reuse | S7 (4 with FE-6) | `TeamTimeOff.tsx` |
| FE-6 | 2.5 | keep, split | S7 and S8 | reject and cancel modals |
| FE-7 | 2.5 | keep, reuse | S9 (3) | `pages/admin-center/settings/settings.tsx`; the page is in Admin Center, not a tab (Prompt 4) |
| FE-8 | 0.5 | keep, reuse | S9 | `FeatureUpgradePreview` |
| FE-9 | 2 | keep, split | S12 and S13 | |
| FE-10 | 1.5 | **drop as a step**: each step carries its own states, theme and i18n | 0 | |
| FE-11 | 2.5 | **reuse**: most of it exists in `LogTimeModal.tsx` | S5d (1.5), optional | `components/time-entries/LogTimeModal.tsx` |
| FE-12 | 2.5 | **defer** with BE-16 | | |
| QA-1 | 1.5 | **fold into** S2 | 0 | |
| QA-2 | 2 | **fold into** S3, S6, S11 | 0 | |
| QA-3 | 1 | **fold into** S12 | 0 | |
| QA-4, REL-1 to REL-3 | | keep, unchanged | | |

### Queue performance (noted in S6)
`GET /approvals` runs the week calculation once per member (five at a time), so its numbers match My week, at a cost of about ten queries per member. A test with 51 members took about 0.2 s against a local database; a large organization on a remote database will be slower, and there is no paging. Later: load holidays, logs, leave and member settings for all listed members in one batched query each, and feed the same pure calculation.

### 5. Open questions (all answered, see Decisions after Prompt 6)
1. **Overtime.** A week with reported above required can never be submitted (Prompt 0 decision 3), and the BRD (3.1.2) is stricter still. How does a member submit a 44-hour week: allow it with a note, ask an approver to unlock it, or raise their target? Also confirm with the client that short weeks may be submitted, since the BRD says Submit is disabled unless Available is exactly 0.
2. **Reject after approve (BRD 3.2.8, PRD open question).** Only inside the back window, or at any age? Who may do it after the window: only the Owner and Admins, by reopening?
3. **Writing logs in another team (R2).** Keep the current behaviour (the log API switches the active team and can be refused for 15 seconds after a manual team switch), or add an org-wide time-log write path for the grid that does not change the active team?
4. **Planned leave in forward weeks (BRD 3.1.15).** A member's leave is `pending` until an Owner or Admin approves it, and Team Leads cannot approve leave. Is that acceptable for the client, or should leave recorded from My Timesheet be approved automatically?
5. **"Overview Dashboard" (BRD 3.2.14).** Is the Approvals tab that dashboard, or is there another screen with one row per member that the client expects?
6. **Auto-approval.** Is a week auto-approved only when the person is the only Owner or Admin in the whole org, or also when no other Owner or Admin shares a team with them? And may an Owner or Admin reopen their own week?
7. **Timezone gaps.** For a member with no timezone, use UTC, or ask them to set one before they can submit? If a member changes timezone mid-week, keep the stored `period_start` and `period_end` for that week?
8. **First week.** Approvals are turned on in the middle of a week. Is that week required (partly), with logs before the switch counted as approved (Prompt 5 says yes)? Or is the first required week the next full week?

### Decisions after Prompt 6
Answers to the eight open questions above.
1. **Overtime:** weeks with reported above required are blocked (reported must be at or below required). The client must sign off on this **together with** short weeks being submittable. Both differ from BRD 3.1.2.
2. **Reject after approve:** allowed only inside the back window. An Owner or Admin can reopen at any age, with a reason.
3. **Cell saves:** a new `PUT /api/v1/timesheets/my/:week/cells` resolves the team from the task and reuses the time-log service functions, with all their checks plus the week lock. It never changes `users.active_team`. This **replaces** "cells save through the existing time-log APIs" (Prompt 4, decision 1, and Demo vs build rule 7). The existing routes stay as they are for the task drawer, Time Entries and timers.
4. **Forward leave:** stays pending until an Owner or Admin approves it, shown greyed out and labelled "pending".
5. **BRD 3.2.14 "Overview Dashboard"** is the Approvals tab queue.
6. **Auto-approval:** only when nobody else can approve (`getApprovers` returns no one besides the person). Event `auto_approved`. That person may reopen their own auto-approved week. Nobody else can reopen their own week.
7. **Missing timezone:** use the environment variable `TIMESHEET_DEFAULT_TZ` (default `UTC`; the client sets `Asia/Colombo`). A timezone change applies from the next week; stored `period_start` and `period_end` are not rewritten.
8. **First week:** the week containing the enable date is the first timesheet week. Earlier weeks count as approved.
9. **Changing `week_start_day` (rule for S9):** it can be changed only while the org has no `timesheets` rows. Otherwise Settings shows it locked, with an explanation. Stored rows keep the boundaries they were created with, so the week service never has to reconcile two week definitions.

**Plan changes confirmed:**
- Bulk entry is deferred (BE-16, FE-12). It is not in the BRD.
- FE-11 reuses `components/time-entries/LogTimeModal.tsx` (optional step S5d).
- QA-1 to QA-3 are folded into the steps, and FE-10 is dropped as a step (each step carries its own states, theme and i18n).

**What decision 3 changes in the plan (one fact I checked):** there is **no time-log service** today. The create, update, delete and split logic is inside the controller (`controllers/task-work-log-controller.ts`: `create` :203, `update` :407, `deleteById` :592, `updateTimeEntry` :650, `splitTimeEntry` :817). The backdate, project-date and daily-limit checks are already shared (`shared/timelog-backdate-restriction.ts`, `shared/timelog-project-date-restriction.ts`, `services/daily-time-limit.service.ts`), but the access checks run in route middleware (`verifyTaskAccess` in `middlewares/verify-task-access.ts`, which is the part that switches the team). So the cells endpoint needs the logic pulled out of the controller first. I added two steps:
- **S3a. Extract the time-log write service** (2 days backend, no behaviour change): move create, update, delete and split bodies into `services/task-work-log.service.ts`, taking `(user, taskId, teamId, ...)` and doing the same checks. The controller and the timer code call it. Existing tests must pass unchanged.
- **S4b. Cell save endpoint** (1.5 days backend): `PUT /api/v1/timesheets/my/:week/cells`.
- S3 now puts the week guard in the service (one place instead of six controller bodies), so it stays at 3 days.
- S5b depends on S4b instead of S3. Backend total goes from 37.5 to **41 days**, frontend stays at 22, so **63 days** in all (not counting the deferred bulk entry and the optional side panel).
- The steps, tests and risk R2 below were updated to match. Questions 1 to 8 are closed.

### Test infrastructure gap: database suites do not run in CI
The timesheet integration suites (`*.integration.test.ts`) skip themselves unless `TEST_SECURITY_DATABASE_URL` points at a disposable Postgres database. `.github/workflows/ci.yaml` does not set it (the backend job runs only the reporting tests), so these suites never run in CI. Run them locally with `npm run test:timesheets:db` in `worklenz-backend` with the variable set. CI config was not changed. Decide whether to add a Postgres service container to the backend job.

### Settings saved but not yet used (S9)
Admins can change these in Admin Center > Settings > Timesheets, but nothing reads them yet. Tick each off as its step lands.
- [x] `email_enabled`, the global email switch (S10; the S11 job must use the same check)
- [x] `email_on_approve`, "emailOnApprove" (S10)
- [x] `auto_remind_members`, "autoMember" (S11)
- [x] `auto_remind_approvers`, "autoApprover" (S11)
- [x] `approval_deadline_offset_min`, the approval deadline (S11, in the approver's timezone)
- [x] `reports_approved_only`, "Approved time only" in reports, finance and Project Insights (S12, S13)

### Notification gaps (S10)
- An email link for someone in several organizations opens in their current organization, so it can show the wrong week or "not found". The bell item switches team first and is not affected.
- The PRD success metrics (on-time submission, approval lag, rejection rate, adoption) are computed from `timesheet_events` in the database (compliance report, S12), not from Mixpanel. Mixpanel is cloud-only UX tracking; self-hosted installs send nothing.
- Automatic reminders send no analytics event. S11 records them in `timesheet_events` and `timesheet_reminder_log`.

### Deadline reminder gaps (S11)
- A reminder is logged before it is sent: a crash or a failed email between the two is not retried.
- A week that ended before the member's earliest active membership needs no timesheet (week service `beforeJoining`): no reminder, not in the queue, and S12 compliance must exclude it. A week already submitted or decided stays, so someone who rejoins keeps their history.
- A week submitted after its week's digest went out does not trigger another digest; it is listed in the next one.

### Team Lead view total is inflated (separate bug ticket, found in S13)
`team_lead_member_stats` joins a member's assigned tasks to every log of that member, so the logged total is multiplied by the number of assigned tasks. Not caused by the timesheet work and not changed.

### Open after S13
Product and client:
- BRD 3.1.2 deviations need the client's written sign-off: short weeks can be submitted, weeks above the required hours cannot (R6, Decisions after Prompt 6 no. 1).
- BRD 3.2.16: the client has to turn `reports_approved_only` on; it is off by default. The analytics dashboards and the Members report stay unfiltered even then.
- PRD not built: bulk entry (FR-7b, BE-16, FE-12); a named fallback approver (the fallback is the Owner plus Admins); "members who must submit" by selected teams; Pro self-submission without approval (turning timesheets on needs Business).
- QA-4 (BRD checklist with the client's settings) and REL-1 to REL-3 (client install, cloud beta, help articles, comparison page, announcement).

Verification:
- No timesheet screen has been checked in a running browser; axe colour contrast does not run in jsdom.
- No email has been sent through a real provider, and the deadline job has not been left running in a server.
- Database suites do not run in CI (above).

Screens and behaviour:
- An approved week older than the 52-week Approvals navigator has no screen to reopen it from.
- Timesheet audit entries sit under "Permission & Settings Changes"; their own category needs a migration.
- New locale keys are in `en` only; emails are English only (separate ticket).
- The approval queue has no paging and runs about ten queries per member (Queue performance, above).
- Notification and deadline reminder gaps (above).

Finance after the development merge (30 Dec 2026):
- The project Finance tab keeps done tasks archived by completing a sprint (`financeTaskScope`); the finance overview, budgets, billable time, utilization, profitability and forecasts still use `t.archived = false`. For a project with a completed sprint they show less than the Finance tab. This comes from development, with the timesheet setting on or off.
- `finance-completed-sprint.integration.test.ts` (development) fails on this branch when it is run: its fake user has the team id `team-123`, and `resolveReportApproval` looks the team up by UUID. It passes with the seeded user and team. It is skipped unless `TEST_FINANCE_DATABASE_URL` is set.

Separate tickets: the Team Lead view total (above), timer-stop checks (Time logging), duplicate `task_work_log` indexes, the unused `working_hours` column.

### Pre-existing test failure
`useTaskTimer.test.tsx` > "task timer subscriptions > starts, ticks, and stops with one active interval" fails with the same assertion at `0a01527c5^` (before S1) and at `d2e624717`. It is not caused by the timesheet work and was left as it is.

### UI alignment gaps (separate tickets)
- Planner adopts `components/shared/week-grid` (separate ticket). `PlannerWorkloadView.tsx` still carries its own inline copy of the look, and has no tests of its own: snapshot it before moving it.
- Planner > Workload range label is wrong across a month boundary ("Dec 28 – 1, 2027"): `rangeLabel` in `features/schedule/PlannerWorkloadView.tsx` formats the end date as `D, YYYY`.

### Time off (separate tickets)
- "Move dates" as a task action when approving time off: not in the current step. Needs a sixth `ResolutionAction`, a date write inside the approval transaction and a migration (see "Time off and timesheets", 5b).
- Planner: make the "⚠ Conflict" marker clickable so it opens the resolve drawer (`features/schedule/leaveMarkers.tsx`, `ResolveTasksDrawer.tsx`). Planner ticket.

## Time off and timesheets

Read-only investigation, 30 Dec 2026, on branch `2623-spec-timesheet-approvals`. No code changed. Paths are under `worklenz-backend/src/` (BE) or `worklenz-frontend/src/` (FE). The week numbers in Section 2 come from running `computeWeekHours`; everything else is from reading the code. Nothing was checked in a running app.

**Main findings**

- Approval-time conflict handling **already exists** (Keep, Unassign, Reassign, Cover, Redistribute). Proposal 5b is about its gaps, mainly "move dates" and where it can be opened from.
- `count_time_off` off changes Required, but the grid was built around it being on (Section 5a).
- Leave can land on the wrong day for members west of UTC (Section 2, "Date shift").
- Logging time on an approved full leave day is allowed with no warning.

### 1. The time-off process

**Who does what.** Approvers are **Owner and Admin** only, decided by role name. Team Leads are not approvers (`isTimeOffApprover`, BE `controllers/schedule-v2/time-off-controller.ts`; FE `hooks/useTimeOffRole.ts`). Routes are in BE `routes/apis/gannt-apis/schedule-api-v2-router.ts` under `/time-off`, outside the paid Planner gate. Guests need "View planner" for any of them (`verifyNonGuestPlannerAccess`).

| Step | Who | What happens | Function |
|---|---|---|---|
| Request | Anyone, for themselves | `pending`. At most 5 per hour. Refused if it overlaps a pending or approved row of the same team member. | `createTimeOff` |
| Add for someone | Owner, Admin | `approved` at once, own leave included. Response carries `conflicting_tasks_count`. | `createTimeOff` |
| Edit | Requester while pending; Owner, Admin while pending or approved | Status unchanged. New dates on an approved leave retire the task choices made for the old days. | `updateTimeOff`, `deactivateStaleResolutions` |
| Approve | Owner, Admin | Pending only, one transaction with the task choices. Needs the `revision` the approver reviewed (409 if the request changed). | `approve`, `approveInTransaction` (`time-off-approval-controller.ts`) |
| Reject | Owner, Admin | Pending only. A note is required (500 characters). | `reject` |
| Resolve later | Owner, Admin | Changes tasks of an approved leave. | `resolve` |
| Cancel | Requester while pending; Owner, Admin while pending or approved | Row kept as `cancelled`. For an approved leave, members added by a partial reassign can be removed (not if they logged time). | `cancelTimeOff`, `getCancelPreview`, `removeAddedMembers` |
| Delete | Owner, Admin | Hard delete, refused (409) once tasks were resolved. | `deleteTimeOff` |

**Notifications** (BE `services/time-off/time-off-notifications.service.ts`): in-app bell and socket only, no email.

| Event | Recipient |
|---|---|
| New pending request | All Owners and Admins except the requester (`notifyApproversOfRequest`) |
| Approved or rejected, with the note | Requester (`notifyRequesterOfDecision`) |
| Owner or Admin adds or cancels leave for someone | That member (`notifyMemberOnTheirBehalf`) |
| Any change | Silent refetch for the member, requester and approvers (`publishTimeOffChange`) |

A member withdrawing their own request, a date edit, and a delete send no bell item.

**`member_time_off` fields** (migrations `1735689600000`, `1789560000000`, `1796700000000`):

| Field | Meaning |
|---|---|
| `team_member_id`, `organization_id` | **Stored per team.** A person in two teams can have two rows for the same days. |
| `start_date`, `end_date` | `TIMESTAMPTZ`; the API writes plain dates |
| `is_full_day`, `hours_off` | Full day, or `hours_off` (above 0, up to 24) **per day** of the range |
| `type` | `vacation`, `sick`, `personal`, `other`, or empty |
| `status` | `pending`, `approved`, `rejected`, `cancelled` (column default `approved`) |
| `reason`, `timezone`, `created_by`, `requested_by`, `decided_by`, `decided_at`, `decision_note` | |

**Where it shows**

| Screen | Shows | Code (FE) |
|---|---|---|
| My team > Time off | All statuses, counts, Approve, Reject, Edit, Cancel, "Resolve N conflicts". Owner and Admin see the team; others only themselves. | `pages/home/home-my-team/TeamTimeOff.tsx`, `time-off/*` |
| Planner Workload and Schedule | "N pending" link in the header; striped "Pending" strip and "⚠ Conflict" label in day cells (Owner, Admin only; neither cell marker is clickable); approved leave as an amber stripe plus "Time Off" (full day) or "Xh Time Off" (part) | `features/schedule/leaveMarkers.tsx` (`useLeaveMarkers`, `PendingLeaveBadge`, `LeaveCellMarkers`), `PlannerWorkloadView.tsx`, `PlannerScheduleView.tsx` |
| Workload legend "Time off / Holiday" | The legend shows one stripe for both, but only full-day leave stripes a cell. A holiday gets the "🎉 Holiday" text only. | `PlannerWorkloadView.tsx` (legend and day cell) |
| Home calendar | Own approved leave as pills; click opens the form | `components/calendars/homeCalendar/HomeCalendar.tsx`, `pages/home/task-list/CalendarView.tsx` |
| Request / add form | Quick action "Request Time Off" or "Mark Time Off", Settings > Team members, Project > Members, Home calendar, Time off tab | `components/schedule/task-timeline/TimeOffCalendar.tsx` |
| My Timesheet and Approvals review | Leave row, pending greyed | `pages/timesheets/my-week/WeekGrid.tsx`, `approvals/ReviewGrid.tsx` |
| Capacity and utilization | Approved leave lowers capacity | BE `calculate_member_capacity_scoped`, `controllers/reporting/reporting-capacity.ts` (`loadTimeOff`, `countCapacity`) |

### 2. How the timesheet uses leave today (S2)

`getUserWeekHours` (BE `services/timesheets/week.service.ts`) loads approved and pending rows of **all** the person's team member rows in the org. `computeWeekHours` and `leaveByDay` (BE `shared/timesheet-week.ts`) then:

- count only working days that are not holidays;
- value a full day at `hours_per_day`, a part day at `min(hours_off, hours_per_day)`;
- take the **larger** value per day across rows, never the sum;
- keep pending leave out of every total; it is returned separately and drawn greyed;
- apply `count_time_off` (default on; `timesheet_settings.count_time_off`, toggle in FE `pages/admin-center/timesheets/SettingsSections.tsx`): on adds approved leave to Reported, off subtracts it from Required.

**Worked example.** Week 5 to 11 Dec 2026, 40 h weekly target, 8 h per day. Mon 7: approved full day. Tue 8: approved 4 h. Wed 9: pending full day. Logged 20 h (Tue 4, Thu 8, Fri 8).

| Case | Setting | Required | Logged | Leave counted | Reported | Available |
|---|---|---|---|---|---|---|
| Wed still pending | on | 40 | 20 | 12 | 32 | 8 |
| Wed still pending | off | 28 | 20 | 0 | 20 | 8 |
| Wed then approved | on | 40 | 20 | 20 | 40 | 0 |
| Wed then approved | off | 20 | 20 | 0 | 20 | 0 |
| Wed pending, plus 8 h logged on Mon (leave day) | on | 40 | 28 | 12 | 40 | 0 |
| Wed pending, plus 8 h logged on Mon (leave day) | off | 28 | 28 | 0 | 28 | 0 |

Available is the same either way. With "strict submit" off (the default) the pending week can be submitted at 32/40 (on) or 20/28 (off); with it on, neither can.

**Date shift (likely bug, needs a ticket).** A leave saved as `2026-12-07` is stored as midnight in the database session's zone. `leaveByDay` converts that instant to the member's zone (decision 12 in "Hours and leave"). With midnight UTC and `America/New_York`, the same example gave: Mon's full day moved to Sunday and was dropped, Tue's 4 h moved to Mon, pending Wed moved to Tue. Required was 36 instead of 28 with the setting off, and Reported 24 instead of 32 with it on. Zones east of UTC (for example `Asia/Colombo`) are correct. The capacity views use the plain date, so the two disagree. This assumes a UTC database session; the server's session zone was not checked.

### 3. Tasks on leave days

**What "has a task on that date" means.** A `tasks_assignees` row for the member, and the date inside `start_date` to `end_date` (one date alone counts as a single day). The hours on that day are the estimate (`total_minutes`) split evenly over the task's working days, then between assignees, with leave resolutions on top (BE `shared/task-hours.ts`, copied to FE `utils/task-hours.ts`).

Other things that look like planning but are **not** checked against leave:

- `project_member_allocations` (project-level date range with seconds per day; `updateResourceAllocation` in `workload-controller.ts`, socket `on_schedule_member_allocation_create.ts`).
- Planner Workload "blocks" (`WlBlock`): local component state only, lost on refresh.
- Tasks with no start and no end date.

**What already detects overlaps**

| Flow | What it does | Code |
|---|---|---|
| Approval drawer | Lists affected tasks: the member's assigned tasks, not archived, not done, touching a working leave day from today on. Subtasks included. | `loadCandidateTasks`, `loadLeaveContext` (`services/time-off/time-off-resolution.service.ts`), `computeAffectedTasks` (`time-off-resolution-planner.ts`) |
| Conflict list | Approved, not-ended leave with tasks that have no decision, at most 100 leaves. Feeds the Planner "⚠ Conflict" label and "Resolve N conflicts". Tasks assigned after approval are picked up too. | `getConflicts`, `countConflictingTasks` |
| Form toast | "N task(s) overlap this time off" after create or edit | `TimeOffCalendar.tsx` (`handleSubmit`) |
| Workload numbers | Leave lowers capacity, so the day can show as over capacity | `calculate_member_capacity_scoped` |
| Per-task conflict API | Returns approved time-off overlaps for one task's assignees. The hook exists (`useFetchTaskConflictsQuery`) but nothing uses it. | `getTaskConflicts` (`task-timeline-controller.ts`) |

Assigning a task or moving its dates onto an approved leave day gives **no warning** at the time.

**What the UI offers to fix it** (FE `pages/home/home-my-team/time-off/ResolveTasksDrawer.tsx`, BE `applyResolutions`, `buildResolution`; audit table `time_off_task_resolutions`):

| Action | Effect |
|---|---|
| Cover by co-assignee | Leave-day hours go to the other assignees; needs enough free time each day |
| Redistribute | Leave-day hours spread over the member's other working days of the task |
| Reassign | A project member (not guest) takes over. Each is listed with their lowest free hours on the leave days. Replaces the member only if the whole task is on leave days; otherwise holds the leave days only. |
| Unassign | Removes the member |
| Keep | Recorded; the task stops counting as a conflict |

There is **no "move dates"** action. Changing a task needs edit rights on it and membership of its team.

### 4. Logging time on a leave day

**Allowed, with no warning or block.** No time-log path reads `member_time_off`: not the services behind manual logs, timer stop and cell saves (`services/task-work-log.service.ts`, `task-work-log-checks.service.ts`, `services/timesheets/cells.service.ts`, `entries.service.ts`), and not `write-guard.service.ts`. The grid leaves leave-day cells editable (`WeekGrid.tsx` sets read-only by week only).

The only effect is on totals. Setting on: the day counts logged plus leave, so a full day with 8 h logged reports 16 h; if the week's Reported passes Required, submit is blocked. Setting off: Required is already lower, so the same limit applies from the other side.

### 5. Proposal (no code yet)

#### a) Hours: option A or option B

Both give the same arithmetic: Required = target − holidays − approved leave, Reported = logged only.

| | A: turn `count_time_off` off for the client | B: remove the setting, always lower Required |
|---|---|---|
| Work | No code; an Admin flips the toggle | Remove it from `computeWeekHours`, settings types, rules and services, the settings UI and locale keys; update tests and snapshots. The column can stay unused. |
| Submit | Same rules. One difference from "on": a week with approved leave and nothing logged cannot be submitted (Reported is 0) unless Required is 0. A full week of leave still can. | Same as A, for every organization |
| Stored weeks | The approvals queue and detail keep stored totals for approved weeks. `GET /my` computes live, so members see old approved weeks recalculated. | Same |
| Reports | No change. Time and finance reports sum `task_work_log`; capacity reports subtract leave on their own path. | Same |
| Other organizations | Unaffected | Every organization with the setting on changes behaviour |

**Screen problems to fix in either option** (they exist today whenever the setting is off):

1. The Leave row shows 8h and 4h in the day cells but a total of 0h (`leaveSeconds` is 0 when not counted).
2. The label "Total (incl. leave)" is then wrong.
3. Daily Available spreads the reduced Required over all working days, leave days included (`dayHours` in FE `features/timesheets/review-grid.ts`). In the example, the full leave day shows 28 / 5 = 5.6 h still to log. It should ask 0 on a full leave day and the remainder on a part day.

**BRD wording.** The BRD defines Reported time as "including both working hours and leave hours", and Required time as reduced only for public holidays. A and B both depart from that. Proposed replacement, to confirm with the client:

> Reported time: working hours logged by the member. Required time: the weekly target minus 8 hours per public holiday, minus approved leave hours. Available = Required − Reported.

PRD FR-2 already subtracts approved time off; FR-3 and the settings table (client: on) would need updating.

**Recommendation:** A now, plus the three screen fixes. Do B only if no organization wants leave counted as reported time.

#### b) Conflicts on approval

The request is mostly built. Keep the current drawer and service, and add:

| Gap | Proposal | Exists | New |
|---|---|---|---|
| Move dates | A sixth action, "Move dates", with a date picker defaulting to the first working day after the leave | `PUT /tasks/:taskId/dates` (`updateTaskDates`); socket `on-task-start-date-change.ts`, `on-task-end-date-change.ts` | `move` in `ResolutionAction`; a date write inside the approval transaction (`updateTaskDates` takes no transaction client); a migration to widen the `action` check and keep old dates. Plan gate and behaviour on cancel (dates stay moved) to decide. |
| Drawer reachable only from the Time off tab | Make "⚠ Conflict" in Planner clickable and open the same drawer; open it from the other add forms' toast too | `GET /time-off/conflicts`, `/:id/affected-tasks`, `POST /:id/resolve` | Frontend only |
| Reassign capacity | Already shows lowest free hours per member. Optionally show per-day hours. | `free_members[].free_by_day` | Frontend only |
| Warning when planning onto leave later | Warn (do not block) when assigning or dating a task into approved leave in Planner | `GET /tasks/:taskId/conflicts` | Call it after the drop or assign |
| Allocations and blocks | Leave out. Blocks have no table, and allocations are project-level ranges rather than tasks. | — | — |

Unchanged by this: Owner and Admin only; pending leave never moves tasks; past days are not touched.

#### c) Should the timesheet warn or block on a full approved leave day?

**Warn, do not block.** People do work on leave days, leave can be approved after time was logged, and a block would have to cover the timer, the task drawer, imports and the grid. Proposed: a note on the cell and in the day header ("You are on approved leave this day") in My Timesheet and the Approvals review, so the approver sees it too. The data is already in `GET /my` (`leave.approved`), so it is frontend only; "full day" means the leave seconds equal the daily hours. Part days get no warning.

### Decisions (30 Dec 2026)

| # | Topic | Decision |
|---|---|---|
| 1 | Hours | Option A. `count_time_off` stays; the client runs with it **off**: leave lowers Required, Reported is logged time only. The setting is not removed. |
| 2 | Move dates | Not now. Separate ticket in Gaps. The five existing actions stay as they are. |
| 3 | Leave-day warning | Warn only, frontend only. |
| 4 | Date shift | Fix now. `member_time_off` dates are plain calendar dates, the date as written, read the same way capacity reads them. They are not converted to the member's timezone. This replaces decision 12 in "Hours and leave" **for leave only**; logs are unchanged. |

The BRD wording proposed in 5a still has to be confirmed with the client.

## Build log

One line per step, added when the step is committed.

- Time off step (leave with `count_time_off` off): leave dates are plain calendar days, read as capacity reads them; the Leave row total, the total row label, daily Available and the Required card follow the setting; approved weeks that can no longer be edited keep their approved totals in `GET /my` (and the review detail reads from them whether leave was counted); full approved leave days carry a note and a cell hint, logging stays allowed. **The date fix changes the totals of open and submitted weeks for members west of UTC** (accepted); an approver with such a week open is asked to check it again. No migration. The client turns `count_time_off` off themselves. Not covered: not checked in a running browser; new locale keys are in `en` only. The 10 failures in `timesheet-s13-setting-off.integration.test.ts` predated this step and are fixed: development's `0fc56d205` changed the task scope in the finance task queries (`financeTaskScope`), SQL text only, with identical results on the seed; snapshots refreshed in 26deb52a2.
- S13: reports phase 2 (snapshots 6de6f03a0, SQL functions b855aad06, finance 2e5c25e6f, labels and docs 6f6887614). Project finance, finance reports, their exports and Project Insights count approved time only while the setting is on, through the S12 filter; report functions take `_excluded_log_ids uuid[] DEFAULT NULL` (migration `1796700009000_timesheet_report_functions_approved_only`, reversible), computed for the report's own scope. 38 setting-off snapshots, recorded before any query changed, are unchanged. "Show all logged time" is now decided by role name (`session.is_admin` is true for Team Leads); that was the only admin-flag use in timesheet code. Capabilities return `reportsApprovedOnly` only while the setting is on, for the "All logged time" label. With about 20,000 logs (13,207 excluded) on a local database: the excluded ids took about 110 ms, each function 8 to 11 ms unfiltered and about 70 ms filtered, the Insights overview about 200 ms; no redesign needed. Not covered: not checked in a running browser; no screen-level test of the finance drawer or the client-side export file names.
- S12: reports phase 1 and compliance (snapshots df79baece, filter and Time Logs db6e4fad3, other reports aad0cbf08, compliance API f9fa8da76, screens in the next commit). `shared/approved-time-filter.ts` and `services/timesheets/approved-time.service.ts` apply only while timesheets are on, `reports_approved_only` is on and the plan includes approvals; responses then carry `approved_only: { applied, can_show_all, pending_seconds }`, and `show_all_time` is honoured for Owners and Admins only. A required week with no timesheet row counts as not approved. Exempt members and guests are judged by their current status. 44 snapshots, recorded before the change, show results and SQL are unchanged with the setting off (one extra lookup query per report is left out of them). Compliance: `GET /api/v1/timesheets/compliance` and `/export`, one unit per member-week, approval lag from the latest submission to the decision without auto-approvals. Screens: a shared notice with the switch, a Compliance page under Reports (Owners and Admins) and a Reports tab in My Timesheet (also Team Leads); PNG exports carry the label. Not covered: not checked in a running browser; the three Time Logs component suites already fail to load (their i18n mock), so the Time Logs screen was checked only with that mock patched temporarily.
- S11: deadline job. `cron_jobs/timesheet-deadlines-job.ts` (every 15 minutes, only with `ENABLE_EMAIL_CRONJOBS=true`, advisory lock) calls `services/timesheets/timesheet-deadlines.service.ts`. Members get one email and bell item per run listing their overdue open or rejected weeks (one log row and event per week) in the current week and back window; each approver gets one digest of every submitted week once a week is past the approval deadline in their timezone. Organizations without the plan are skipped. An automatic member reminder sets `last_reminded_at`; `reminded` events carry `{source: auto, recipient: member|approvers}` and the history says which. Migration `1796700008000_timesheet_reminder_log_org` adds `organization_id` to the log's unique key. Not covered: the job was not left running in a server; no email was sent through a real provider; not checked in a running browser; new locale keys are in `en` only.
- S10b: audit log and analytics. `services/timesheets/timesheet-audit.service.ts` logs approve (one entry per week, bulk included), reject, reopen, approver added and approver removed, after the commit and without delaying the action; settings changes were already logged by S9. The entries are under "Permission & Settings Changes": a category of their own needs a migration, because `audit_events.category` has a `CHECK` constraint. Browser Mixpanel events (no names or ids): `timesheets_enabled`, `timesheet_submitted {short}`, `timesheet_approved {bulk, short}`, `timesheet_rejected`, `timesheet_reopened`, `timesheet_reminder_sent {type: 'manual'}`, `upgrade_prompt_shown {source}`; upgrade clicks keep `upgrade_plan_click`. New label keys are in `en` only. Not covered: not checked in a running browser; Mixpanel sends only on app.worklenz.com.
- S10: notifications. The S4/S6 hook now calls `services/timesheets/timesheet-notifications.service.ts`: bell items, emails (five Pug templates) and the `TIMESHEET_UPDATED` socket event. Bells and emails go to the week's approvers (Team Leads and optional approvers; Owner and Admins only without a Team Lead) or to the member; the socket event also reaches everyone else who can decide. Nobody is told about their own action, except `auto_approved` (in-app only); `recalled` only refreshes screens. Emails are sent in the background after the request (there is no general email queue) and failures are logged with the timesheet id and event. A mute on any of a person's `notification_settings` rows in the organization mutes; the two switches are on Settings > Notifications (`GET/PUT /settings/notifications/timesheet-emails`), and rejection emails always send unless the org switch is off. New locale keys are in `en` only. `?open=` opens the review drawer, also for weeks older than the queue reaches. Not covered: not checked in a running browser; no email was sent through a real provider.
- S9: settings. `GET/PUT /timesheets/settings` and `/settings/members` (Owner or Admin by role name, 403 otherwise; writes Business-gated, except `{ "enabled": false }` so a downgraded workspace can turn timesheets off). An Admin of any team can change these workspace-wide settings. Every changed value goes to the audit log (`timesheet_setting_changed`, `timesheet_member_changed`; non-blocking, like other audit events). Migration `1796700007000_timesheet_email_on_approve`. Page at `/worklenz/admin-center/settings/timesheets` (card on Admin Center > Settings), "Settings" link on My Timesheet, locked preview on Pro (settings page and Approvals tab, Owners and Admins only; clicks tracked as `upgrade_plan_click`). Members over a lowered approver maximum keep their approvers and show "N of M, over the new limit". Not covered: not checked in a running browser; axe colour contrast does not run in jsdom.
- S8: optional approvers. Routes and rules as in the S8 section, in `approvers.service.ts`; changes are serialised per member (advisory lock), a repeated add or remove is a silent success, and `approver_added` / `approver_removed` go on the member's current week (none for exempt members). Approvers tab in `pages/timesheets/approvers/`, shown with `canManageApprovers` and approvals not locked. Not covered: not checked in a running browser; axe colour contrast does not run in jsdom; no team filter in the UI (the API accepts `teamId`).
- S7 follow-ups: "Send reminder" in the review drawer (same limit and state as the table). Owners and Admins can look back 52 weeks in Approvals (server and navigator); Team Leads and optional approvers keep the back window, and so does `pending-count`. Because weeks can now be older than the window: rows carry `remindable` (inside the window or submitted before; `remind` refuses otherwise with `WEEK_OUT_OF_RANGE`), Reject of an approved week is offered only inside the window, and `window.backEarliest` marks it.
- S7 (UI): Approvals tab (`pages/timesheets/approvals/`): week navigator (back window), summary, status chips, team filter, queue with row and bulk actions, review drawer with a read-only grid (Leave and Available rows, entry descriptions in a popover), reject and reopen reason modal, one confirm for short weeks. Actions live in `features/timesheets/useApprovalActions.ts`; approvals send the version and totals on screen. The tab needs `isApprover` and approvals not locked; the guard and rail admit `hasTimesheet` or such an approver. Not covered: not checked in a running browser; axe colour contrast does not run in jsdom; no Remind button inside the drawer; an approved week outside the back window has no screen for an Admin to reopen it from.
- S7 (backend): `GET /approvals/pending-count` (submitted weeks in the back window); the queue gained `teams` and `rows[].remindedToday`. Old-week rule, replacing the S6 one: a member can open, submit and recall any of their own weeks at any age once it has a `submitted` or `resubmitted` event; editing only while open or rejected (before the window this holds even with `lock_approved` off); never-submitted weeks outside the window stay `WEEK_OUT_OF_RANGE`. The locked-week `openable` flag follows the same rule.
- S6: approver APIs under `/api/v1/timesheets/approvals` (all Business-gated): queue (`?week=&status=&teamId=`, back window to the current week), week detail, approve, reject, bulk approve, reopen, remind (`services/timesheets/approvals.service.ts`, `approvals-queue.service.ts`; rules in `shared/timesheet-approval-rules.ts`). `canApprove` and `listApprovableMembers` sit beside `getApprovers`; a guest can no longer be an optional approver. Decisions lock the row and answer 409 `ALREADY_DECIDED` with who and when. `approve` and bulk items take the optional `requiredSeconds` and `reportedSeconds` the approver saw and answer 409 `TOTALS_CHANGED` when they no longer hold; S7 should send them. Approve clears `rejection_reason`. `version` is required on every approver action (400 `VERSION_REQUIRED`; a mismatch is 409). A member can open (`GET /my`), edit (cell saves) and resubmit their own week at any age when it is rejected, or open with a reopen after its last decision; other weeks outside the window stay `WEEK_OUT_OF_RANGE`, including that week once resubmitted. `rejectedWeeks` lists rejected weeks of any age. Migration `1796700006000_timesheet_events_metadata` adds `timesheet_events.metadata` (for `short: true`). `GET /my` gained `timesheetId` and `events[].short`. Not covered: the hook is still a no-op (S10); not called from a running server.
- S5c.2 (banner af7a590ea, API 2f3a9990f, UI in the next commit): the `TIMESHEET_LOCKED` 409 carries `ownerId`, `ownerName` and `openable`; timer replies carry what the prompts need. `features/timesheets/TimesheetLockPrompts.tsx`, mounted in `AppShellLayout`, owns the timer-stop modal (Save to today, Discard with a confirm, Cancel), the refused-start notice and the refused-write notice (from the `api-client` interceptor, so the task drawer, Log time and Time Entries need no wording of their own). Wording by owner and status is in `locked-week.ts`; "Open week" only for the member's own week inside the window. Fixed on the way: the task list showed a refused stop as stopped; "log remaining" lost save-to-today; `useTaskTimer` threw before its daily-limit dialog (`setLocalStarted`). Not covered: not checked in a running browser; no unit test for the `useTaskSocketHandlers` guard or the two form catches. If Save to today exceeds the daily limit while no control for that task is on screen, no limit dialog appears and the timer keeps running.
- S5c (API 7c5e8d9fd, UI in the next commit): `GET /my` gained `approvers` (from the S4 `getApprovers`: Team Leads and optional approvers, Owner and Admins only without a Team Lead), `decision` (who and when, `auto` for auto-approval), `submitDueAt` and `overdue` (from `submit_deadline_offset_min`), and `rejectedWeeks` (inside the window). Frontend in `pages/timesheets/my-week/`: `SubmitBar`, `SubmitModal`, `WeekStatusBanner` (replaces the grid's read-only notice), `RejectedWeeksStrip`, `HistoryTimeline`; wording of `canSubmit` in `features/timesheets/submit-state.ts`; rejected count on the My week tab, so the tab bar now shows with a single tab. With `approvalsLocked` all of this is hidden and the grid keeps its old notice. The future-week banner does not offer leave planning. **Moved to S5c.2 (next step):** `TIMESHEET_LOCKED` handling in the task drawer and timers, including "save to today" (acceptance tests 4 and 5 of S5c). Not covered: not checked in a running browser; axe colour contrast does not run in jsdom.
- S5b.1 (endpoints 374ed6ba2, drawer 27e752a24): `POST /api/v1/timesheets/my/entries`, `PATCH` and `DELETE /my/entries/:id` (`services/timesheets/entries.service.ts`) on the S3a service: own entries only (403), team from the task, `users.active_team` never touched, task access, date rules, daily limit and week lock (both weeks on a move), no Business gate. `start`/`end` without an offset are the member's local time; a range across local midnight is stored as two entries. `GET /my` grid rows carry `logs` (id, date, start, end, seconds, description). Moving an entry to another task stays within one team (the S3a move rule); the drawer does not offer it. Frontend: `EntriesDrawer` opens from the "..." on any cell with time, the entry count and "Edit entries"; it does not use `LogTimeModal` or `EditTimeEntryModal`, so the optional `initial*` props S5b added to `LogTimeModal` had no caller and were removed right after (the file is back to its pre-S5b state). Also fixed: empty cells showed "0" instead of the placeholder (three S5b grid tests failed on it). Not covered: not checked in a running browser; axe colour contrast does not run in jsdom.
- S1 (0a01527c5): schema migration `1796700004000_timesheet_approvals_schema` and the `timesheet_approvals` feature key (Business only, always enforced).
- S2 (ba739ae07): week service `getUserWeekHours` (shared/timesheet-week.ts, services/timesheets/), unit and integration tests.
- S3 (2ba3451f5): write guard `assertWeekEditable` (services/timesheets/write-guard.service.ts), applied in the six time-log controller functions, timer start and stop (with `save_today`), Jira worklog import (`skippedLocked`), and `logs_deleted` events before task and project deletes. Member removal needs no event: `remove_team_member` deletes only the `team_members` row, and `task_work_log` references `tasks` and `users`, not `team_members`.
  - **For S4 (submit):** (1) get-or-create the timesheet row (`getOrCreateTimesheet`, the ON CONFLICT path); (2) in the submit transaction, `SELECT ... FOR UPDATE` on that row; (3) only after the lock, recompute required and reported from the database and then check `canSubmit`. Never use totals read before the lock. Every guarded write holds `FOR SHARE` on the row, whatever its status, until its transaction ends, and the guard creates the open row first when a week has none (except for exempt members, guests, weeks before approvals were enabled, or approvals off). So a submit either waits for a write in flight and counts it, or commits first and the write gets 409. Also refuse the submit while `hasRunningTimerInWeek(userId, orgId, weekStart)` is true.
  - **For S3a:** the guard calls sit in the controller now. Move them with the logic into the time-log service; `createWeekGuard(client, teamId, { known })` and `timesheetsOnColumn()` are the entry points.
  - **Timer stop reply:** a socket payload `{ code: "TIMESHEET_LOCKED", status: 409, canSaveToday, weekStart, timesheetStatus, message }` on the existing stop event. `save_today: true` on a stop logs the duration dated now. The frontend only shows a toast and keeps the timer running; the save-today button is for the frontend step.
- S4 (df1f95c64): member APIs under `/api/v1/timesheets`: `GET /me/capabilities` (200 with `hasTimesheet:false` when off), `GET /my?week=` (400 `WEEK_OUT_OF_RANGE`, `INVALID_WEEK`), `POST /my/:week/submit` and `/recall` (Business-gated). Services in `services/timesheets/`: `my-week`, `submit`, `capabilities`, `approvers` (a minimal `getApprovers`, `isApproverOfAnyone`, `hasOtherApprover`, needed here for capabilities and auto-approval; S6 adds `canApprove` and the approver writes on top), `notify-hook` (no-op until S10). Off, guest and exempt answer 404 `TIMESHEETS_NOT_ENABLED` (capabilities excepted). Submit follows the protocol above (row lock, recount after the lock, 25-race test). Migration `1796700005000_timesheet_events_resubmitted` adds the `resubmitted` event the S1 list lacked. Settings now read `back_weeks` and `forward_weeks`. The cell save endpoint is S4b, committed next.
- S5b (b83f18c3d): weekly grid in My week (`pages/timesheets/my-week/WeekGrid.tsx`): AntD Table with project group rows (team label when `showTeamLabel`), task rows with a read-only Billable tag, Sat–Fri columns plus Total, a display-only Leave row (pending leave greyed with a "pending" tag), a daily total row, and holiday names on the day headers. Cells are `InputNumber` in hours (0.25 step, accepts `1:30` and `1,5`; `parseHours` and `hoursToSeconds` in `features/timesheets`) and save on blur or Enter through `PUT /my/:week/cells`; Enter moves to the cell below. `useCellSaver` shows the new value at once, rolls back only a refused cell and shows its reason inline (`TIMESHEET_LOCKED`, `CELL_HAS_MULTIPLE_ENTRIES` with an "Edit entries" button that opens `LogTimeModal` for that task and day, `INVALID_DURATION`, and the API message for date, backdate and daily-limit refusals). The PUT returns no totals, so the grid refetches `GET /my` once, 800 ms after the last save (`refetchDebounce`), and the cards and totals come from that. Added rows ("+ Add task row", "Copy rows from last week") are empty and kept in localStorage under `worklenz.timesheets.rows.<userId>.<weekStart>`, dropped once the API has time for the task. The grid is read-only when `editable` is false or `canSubmit.code` is `FUTURE_WEEK` (FR-12). `LogTimeModal` gained optional `initialProjectId`, `initialTaskId`, `initialTaskName`, `initialDate` (existing callers unchanged). Note: the modal creates a new entry; it does not edit the existing ones. Frontend `tsc` stays at 85. Not covered: axe colour contrast does not run in jsdom.
- S5a (30bc00c70): My Timesheet shell at `/worklenz/home/my-timesheet`. `GET /timesheets/me/capabilities` and `GET /my` through RTK Query (`api/timesheets/timesheets.api.ts`, `timesheetsApi` in the store); `useTimesheetRole()` reads only the capabilities endpoint; `TimesheetGuard` shows a spinner while loading, redirects to Home only on `hasTimesheet: false`, and shows an error with retry on failure. Home rail item `my-timesheet` (after My Team) uses a new `requiresTimesheet` flag that `resolveNavState` filters on (new `hasTimesheet` argument); it is guest-excluded and appends for users with a customised order (tested). The page has `?tab=` structure but only My week; Approvals, Approvers and Reports tabs come with their steps. Week navigator (Sat 12 Dec – Fri 18 Dec 2026, `?week=`) disables from the API's `window.previous`/`next` only. Required, Reported and Available cards; seconds become hours in `features/timesheets/format-hours.ts`. New `timesheets` i18n namespace (en only; the rail label is `myTimesheet` in `home-sidebar`). Added dev dependency `vitest-axe` (matcher registered in `src/test/setup.ts`). `isTeamLead()` is not added yet: nothing in S5a needs it. Frontend `tsc` stays at 85. Not covered: axe colour-contrast does not run in jsdom, so check contrast by eye in both themes.
- S4b (43e61103d): `PUT /api/v1/timesheets/my/:week/cells` with `{ cells: [{ taskId, date, seconds }] }` (`services/timesheets/cells.service.ts`). Seconds, not hours; 422 `INVALID_DURATION` unless a whole number of minutes between 0 and 86400. One transaction, one savepoint per cell, per-cell results (200 with `allSaved`). Each cell calls `checkTimeLogAccess`, `checkTimeLogDates` and the S3a service functions (`createTimeLogs`, `updateTimeLog`, `deleteTimeLog`, which now take an optional caller-owned client; the 35 snapshots pass unchanged). Team comes from the task; `users.active_team` is never touched. A cell must be in the requested week (422 `DATE_NOT_IN_WEEK`) and the task in the person's organization. Not Business-gated (it is time logging); the S3 week lock applies per cell. `TaskWorklogController.emitTaskTimeLogUpdated` is now public (visibility only) so the cells route notifies each task's own team.
- S3a (cea0bf60a): time-log service `services/task-work-log.service.ts` (`createTimeLogs`, `updateTimeLog` incl. move, `deleteTimeLog`, `updateTimeEntry`, `deleteTimeEntry`, `splitTimeEntry`) and `services/task-work-log-checks.service.ts` (`resolveTaskTeam`, `checkTimeLogAccess`, `checkTimeLogDates`). The six controller functions keep request parsing and permission 403s and delegate; the S3 guard calls moved into the service. Responses and SQL order proven unchanged by the 35 baseline snapshots committed first (114d3940c). `checkTimeLogAccess` matches `verifyTaskAccess` allow/deny across 12 role/team scenarios and never touches `users.active_team`. Timer stop and the Jira import are unchanged. `resolveTaskProjectTeamContext` and `sessionForTaskProjectTeam` are now exported (no behaviour change).
