# Timesheet approvals PRD

Dec 16, 2026 · @Someone

## Summary and problem

Worklenz will add weekly timesheet submission and approval to core, sold on Business only, with every client-specific rule from the enterprise BRD expressed as an org setting rather than a fork.

Today a member logs time against tasks and an owner, admin or team lead can report on it, but nobody signs off on it. The enterprise client's BRD (Phase 02, 14 Dec 2026) names the result: missed and under-reported hours, time kept in other systems, and no trusted view of utilization. Agencies and services firms that bill from Worklenz time have the same gap, and it is the most common reason they buy a separate timesheet tool.

The feature has four parts:

1. **My Timesheet**: a weekly grid per member with required, reported and available hours, and a Submit button.
2. **Approvals**: a queue where a member's Team Lead (and up to N optional approvers) approve or reject with a reason.
3. **Rules and reminders**: deadlines, holiday-aware required hours, strict submit, and automated emails to members and approvers.
4. **Trusted reporting**: an org toggle so reports and dashboards count only approved time.

What Worklenz already has, and this builds on: `task_work_log` entries dated by `created_at` in the user's timezone, the org holiday calendar and `member_time_off`, `organizations.working_hours` and working days, the Team Lead hierarchy via `team_members.reports_to_member_id`, the entitlement registry, and the cron job runner.

UI design for My Timesheet, the approver queue and Settings > Timesheets: [Timesheet approvals mockups](https://claude.ai/artifact/9ueGUrVzpp4mVE7Am4dCGQ).

## Goals and non-goals

**Goals**

- Ship the enterprise client's full BRD workflow (FR 3.1.1 to 3.2.21) from the core codebase, configured through settings only.
- Make approvals a reason to buy or upgrade to Business: a feature agencies already pay $14 to $18 per user elsewhere to get.
- Raise weekly time-logging completeness for teams that turn it on (target in Success metrics).
- Give owners a switch that makes reports count only approved time, so finance and billing can trust them.

**Non-goals for v1**

- Monthly or semi-monthly approval periods (Teamwork offers monthly; we ship weekly first and keep `period` in the schema).
- Per-entry approval, project-level approvers or multi-stage chains (Team Lead then Finance).
- Leave requests and leave approval. Leave is read from the existing time-off records; requesting it stays out of scope.
- Payroll or invoicing exports beyond today's CSV and report exports.
- A new role. Approval rights come from the reporting line and the optional-approver list, in line with the Team Lead PRD.

## Personas

| Persona | Worklenz role | What they need from this |
| --- | --- | --- |
| Member | Member (also Team Lead, Admin for their own time) | See in one place what is still missing this week, fill it fast, submit once, and know why a sheet came back. |
| Team Lead (mandatory approver) | Team Lead, with members reporting to them | One queue of their reports' weeks, who has not submitted, a day-by-day view, approve in bulk, reject with a reason, nudge late members. |
| Optional approver | Any non-guest member added by the Team Lead or an admin | Cover for the Team Lead (leave, large teams) with the same powers on the members assigned to them. |
| Owner or Admin | Owner, Admin | Turn the feature on, set the org's rules, holiday calendar and per-member hours, see compliance across teams, reopen approved weeks. |
| Finance or PMO reader | Admin or report viewer | Reports and exports that count only approved time, with a clear label saying so. |

## How Teamwork does it and where we differ

Teamwork.com keeps approvals for its top two plans (Optimize and Enterprise, sales-priced), runs weekly or monthly periods, and has admins map each approver to "Everyone" or named people. Members submit from My timesheet (sheet or calendar view), approvers work in Time > Approvals, and an approved sheet locks until someone reopens it. There is no reject status: the approver uses "Request changes" with a note.

| Area | Teamwork.com | Worklenz plan | Why |
| --- | --- | --- | --- |
| Who approves | Admin assigns approvers to people by hand | Team Lead from the reporting line is the mandatory approver automatically; up to N optional approvers per member | No setup for orgs that already use Team Leads; matches the client BRD |
| Expected hours | Not modelled; submit needs at least one entry | Required hours per week from working days, holiday calendar, time off and a per-member override; shows Available time | Under-reporting is the client's main problem |
| Submit rule | Any time in the period | Optional strict submit: only when Available time is 0 | Client requirement, off by default for everyone else |
| Statuses | Unsubmitted, In review, Approved | Open, Submitted, Approved, Rejected (reason required) | A named Rejected state is clearer for members and easy to report on |
| Late weeks | Not covered in the docs | Unsubmitted weeks listed in the approver queue, with one-click reminders and automatic deadline emails | The client wants to chase missing sheets |
| Deadlines | Reminders mentioned, not detailed | Submission and approval deadlines with emails to members and approvers | Client: Friday and Monday midnight |
| Recall | Not described | Member can recall a submitted week until it is decided | Avoids reject round trips for small fixes |
| Reports | Approved time used for billing | Org toggle: reports count approved time only, with a visible label | Trusted utilization numbers |
| Periods | Weekly or monthly | Weekly in v1, week start day configurable | Smallest useful scope; schema allows monthly later |
| Price | Optimize and up, contact sales | Business ($10 annual) or Pro add-on | Undercut on price, a clear upgrade path |

Sources: [Time approvals](https://support.teamwork.com/projects/time-tracking/time-approvals), [Review and approve timesheets](https://support.teamwork.com/projects/time-tracking/review-and-approve-timesheets), [Submit your weekly timesheet](https://support.teamwork.com/projects/time-tracking/submit-your-weekly-timesheet), [My timesheet](https://support.teamwork.com/projects/time-tracking/my-timesheet), [Track and manage time](https://support.teamwork.com/projects/time-tracking/track-and-manage-time-in-my-timesheet), [Calendar view](https://support.teamwork.com/projects/time-tracking/my-timesheet-calendar).

## User stories

**Member**

1. As a member, I open My Timesheet and see this week's required, reported and available hours, so I know what is missing before the deadline.
2. As a member, I log or adjust time per task and day in a weekly grid, and my leave and public holidays show without my logging them.
3. As a member, I submit the week in one click, and I see why Submit is disabled when strict submit is on and hours are short.
4. As a member, I recall a submitted week before it is decided, fix it and submit again.
5. As a member, when my week is rejected I get an email and an in-app notice with the reason, and Submit is enabled again.
6. As a member, I go back up to 3 weeks to submit a missed week, and forward up to 3 weeks to see planned leave.

**Approver**

7. As a Team Lead, I see every report's week in one queue with status, hours and who has not submitted.
8. As a Team Lead, I open a member's week and see hours per day and per task, with descriptions, before deciding.
9. As a Team Lead, I approve one or many weeks at once, and reject one with a required reason.
10. As a Team Lead, I add or remove up to 3 optional approvers for a member, and they see that member's weeks too.
11. As any approver, I see who decided a week and when, so we do not act twice.
12. As an approver, I send a reminder to members who have not submitted, singly or in bulk.
13. As an approver, I can reject a week I already approved, with a reason, while it is inside the 3-week window.

**Owner or Admin**

14. As an admin, I turn approvals on and set the week start, deadlines, weekly hours, strict submit, windows, approver limit and email switches.
15. As an admin, I set a different weekly target for part-time members or exempt someone.
16. As an admin, I make reports count only approved time and can see compliance by team.
17. As an admin, I reopen any approved week and see a full history of who did what.

## Functional requirements

IDs in brackets map to the client BRD.

### Timesheet week and numbers

- FR-1. A timesheet is one person, one organization, one week, however many teams, practices or departments they belong to (client decision, 16 Dec 2026). The week starts on the org's week start day (client: Saturday) in the org's timezone. A row is created lazily the first time anyone opens, logs into or is reminded about that week \[3.1.2\].
- FR-2. **Required time** = weekly hours target minus holiday hours minus approved time off, never below 0 \[3.1.2\]. Holiday hours = daily hours for each org holiday on a working day. The target is the member override if set, else the org default (client: 40).
- FR-3. **Reported time** = sum of the person's `task_work_log` entries dated in the week, across every team in the organization, plus leave hours from `member_time_off` in any of their teams; a day marked off in two teams counts once \[3.1.2\]. Leave counts toward reported time only when the org setting "Count time off as reported" is on (client: on), and in that case it is not also subtracted from required time.
- FR-4. **Available time** = Required minus Reported. Shown signed: negative means overtime \[3.1.2\].
- FR-5. Strict submit on: Submit is disabled unless Available is 0 or less, with a tooltip saying how many hours are missing \[3.1.2\]. Strict submit off: Submit is enabled once the week has any time or the required time is 0.

### Member flow

- FR-6. "My Timesheet" appears in the Home sidebar for every non-guest member when the feature is on \[3.1.1\].
- FR-7. The page shows a weekly grid: rows are tasks (grouped by project), columns are days, cells are hours; plus a Leave row, daily totals and a week total. Holidays are not a row: they are marked on the day's column header and already taken out of required time (BRD 3.2.14). Each task row shows its team when the person is in more than one. Cells edit through the existing time-log create, update and delete APIs, so the daily limit, backdate limit and project date rules still apply.
- FR-7a. **Individual entry.** Clicking a cell opens a side panel for that task and day: its existing entries (edit, delete) and an add form matching today's Log time page (Duration or Time range, hours and minutes, description, billable). Typing a number straight into a cell with a single entry, or none, saves it inline; Tab moves to the next cell. A "+ Log time" button opens the same form with project, task and date pickers for a task not yet on the grid.
- FR-7b. **Bulk entry.** A "Bulk entry" dialog shows the week as an editable table: one row per project and task, an hours box per day, a row description and billable flag. Rows can be added by hand, copied from last week or filled from the member's assigned tasks. Each new filled cell becomes one time log on that day; changing a cell with entries adjusts the latest entry, and clearing it deletes them. Daily totals and the week's required-hours check update as the member types, and one Save writes every change in a single transaction, with the same daily limit, backdate and lock rules as single entries.
- FR-8. Status badge per week: Open, Submitted, Approved, Rejected \[3.1.3 to 3.1.6\]. Rejected shows the reason, the approver and the time.
- FR-9. Submit asks for an optional note, then moves the week to Submitted and notifies approvers \[3.1.4, 3.1.7, 3.1.8\].
- FR-10. While Submitted, entries in that week are read-only. The member can Recall until an approver acts, which returns the week to Open (improvement on the BRD).
- FR-11. When Approved, entries in that week are locked for everyone except a reopen by an approver or admin \[3.1.5\].
- FR-12. Back and forward navigation is limited by the org windows (client: 3 back, 3 forward) \[3.1.14, 3.1.15\]. Weeks inside the back window can be submitted; forward weeks are view-only except for planned leave.

### Approver flow

- FR-13. A person's mandatory approvers are the Team Leads they report to (`reports_to_member_id`) in each of their teams. Any one of them can decide the whole week, and the first decision wins. If the person reports to no Team Lead in any team, the org's fallback approver applies (default: all owners and admins) \[3.2.1\].
- FR-14. The mandatory approver or an admin can add optional approvers per member, up to the org limit (client: 3), and remove them \[3.2.2 to 3.2.4\].
- FR-15. Every assigned approver sees the member's submitted weeks. The first decision wins; others see who decided and when \[3.2.5\].
- FR-16. Approvers open "Approvals", a tab inside My Timesheet shown only to people with at least one assigned member \[3.2.6\]. The queue lists one row per member per week with status, required, reported, available and submitted time, and includes members who have not submitted after the deadline \[3.1.12\].
- FR-17. Approve moves the week to Approved; Reject requires a reason and moves it to Rejected \[3.2.8, 3.2.9\]. Bulk approve is allowed; bulk reject is not.
- FR-18. An Approved week can still be rejected with a reason inside the back window (client behaviour) \[3.2.8\]. Admins can reopen any week to Open at any age, with a reason.
- FR-19. Opening a row shows the member's week by day (week start to end) and by task, with descriptions and daily totals \[3.2.14, 3.2.15\].
- FR-20. Approvers can send a reminder to one or many members with Open or Rejected weeks, at most once per member per day \[3.2.12\].
- FR-21. Approvers can navigate back through the back window and act on pending weeks there \[3.2.20\].

### History

- FR-22. Every status change, reopen, reminder and approver change is written to a timesheet event log with actor, time and comment, and shown as a timeline in the week view.

### Status lifecycle

*Diagram: A week only counts once an approver approves it (timesheet status lifecycle · 4 states)*

Only Approved weeks feed approved-only reports. Rejected sends the week back to the member with the reason; Submit is enabled again.

## Settings model

All settings live per organization under Settings > Timesheets, editable by Owner and Admin. Defaults are chosen for a typical Worklenz team; the client column is what the enterprise client will set.

| Setting | Type | Default | Client value |
| --- | --- | --- | --- |
| Timesheet approvals enabled | on/off | off | on |
| Week starts on | weekday | Monday | Saturday |
| Weekly hours target | hours | org working hours x working days (8 x 5 = 40) | 40 |
| Count time off as reported time | on/off | on | on |
| Strict submit (only when available time is 0) | on/off | off | on |
| Submission deadline | weekday + time, relative to week end | last day of week, 23:59 | Friday 23:59 |
| Approval deadline | weekday + time, after week end | 3 days after week end, 23:59 | Monday 23:59 |
| Weeks members can go back | 0 to 12 | 3 | 3 |
| Weeks members can go forward | 0 to 12 | 3 | 3 |
| Max optional approvers per member | 0 to 10 | 3 | 3 |
| Fallback approver when no Team Lead | owners and admins / named person | owners and admins | owners and admins |
| Lock entries once approved | on/off | on | on |
| Reports count approved time only | on/off | off | on |
| Exclude weeks not approved after the back window from reports | on/off | follows the line above | on \[3.2.21\] |
| Email notifications | on/off | on | on \[3.1.9\] |
| Automatic member reminder after submission deadline | on/off | on | on \[3.1.12\] |
| Automatic approver reminder after approval deadline | on/off | on | on \[3.2.18\] |
| Members who must submit | all non-guest members / selected teams | all non-guest members | all |

Per member (Settings > Timesheets > Members, or from the member's profile):

- Weekly hours target override (for part-time members).
- Exempt from timesheets (contractors, owners).
- Optional approvers (also editable by the member's Team Lead).

Holidays reuse the existing org holiday calendar (Settings > Holidays, with country import). Each holiday on a working day removes one day's hours from required time, matching the BRD's "8 hours per public holiday" rule while still working for orgs with a 7.5-hour day.

## Data model and API sketch

Time entries stay in `task_work_log` unchanged. A week's entries are found by date, the same way the backdate and daily-limit code already date a log: `created_at` converted to the user's timezone. No column is added to `task_work_log` in v1; a week is locked by checking its timesheet's status when an entry in that range is written.

### New tables (one node-pg-migrate file in `database/pg-migrations`)

| Table | Key columns | Notes |
| --- | --- | --- |
| `timesheet_settings` | `organization_id` PK, `enabled`, `week_start_day` 0-6, `weekly_hours`, `count_time_off`, `strict_submit`, `submit_deadline_offset_min`, `approval_deadline_offset_min`, `back_weeks`, `forward_weeks`, `max_optional_approvers`, `fallback_approver`, `lock_approved`, `reports_approved_only`, `email_enabled`, `auto_remind_members`, `auto_remind_approvers`, `scope` jsonb | One row per org; created with defaults when first enabled |
| `timesheet_member_settings` | (`organization_id`, `user_id`) PK, `weekly_hours_override` nullable, `exempt` | Part-time and exempt members |
| `timesheet_approvers` | `id`, `organization_id`, `user_id`, `approver_user_id`, `added_by`, `created_at`; unique (`organization_id`, `user_id`, `approver_user_id`) | Optional approvers only, per person across the org. The mandatory ones are read live from `team_members.reports_to_member_id` in each of the person's teams, so a reporting-line change applies at once |
| `timesheets` | `id`, `user_id`, `organization_id`, `week_start` date, `status` enum (open, submitted, approved, rejected), `required_seconds`, `reported_seconds`, `submitted_at`, `submitted_by`, `submit_note`, `decided_at`, `decided_by`, `rejection_reason`, `last_reminded_at`, `version`; unique (`user_id`, `organization_id`, `week_start`) | Numbers are snapshotted on submit and on decision, so a decision records what the approver saw |
| `timesheet_events` | `id`, `timesheet_id`, `action` (submitted, recalled, approved, rejected, reopened, reminded, approver\_added, approver\_removed), `actor_id`, `comment`, `created_at` | Audit trail; also feeds the existing activity log export |

Required time reuses `organization_working_days`, `organizations.working_hours`, the org holiday tables and `member_time_off`. The capacity function in `20260114000000-capacity-calculation-function.sql` already joins these; the timesheet service should share that logic, not copy it.

### Write guard on time entries

The create, update, delete and split handlers in `task-work-log-controller.ts` call a new `assertWeekEditable(userId, teamId, date)` next to the existing `getBackdateViolation` and `checkDailyTimeLimit` checks. It returns 409 with code `TIMESHEET_LOCKED` when the week is Submitted, or Approved with locking on. Timers that stop inside a locked week are saved to the next open day only if the member confirms; otherwise the stop is refused with the same code.

### API (`/api/v1/timesheets`, gated by feature key `timesheet_approvals`)

| Method and path | Who | Purpose |
| --- | --- | --- |
| `GET /my?week=YYYY-MM-DD` | member | Week with numbers, status, grid (task x day), leave and holiday rows, events |
| `POST /my/:week/submit` | member | Submit, with optional note; 422 `STRICT_SUBMIT_SHORT` when hours are short |
| `POST /my/:week/recall` | member | Back to Open while still Submitted |
| `GET /approvals?week=&status=&team_id=` | approver | Queue rows for members the caller approves, including not-submitted |
| `GET /:id` | member, approver, admin | One week in detail |
| `POST /:id/approve` | approver | Approve; uses `version` to refuse a stale decision |
| `POST /:id/reject` | approver | Reject with required `reason` |
| `POST /approvals/bulk-approve` | approver | List of ids; returns per-id result |
| `POST /:id/reopen` | admin, approver in window | Back to Open with reason |
| `POST /remind` | approver | `{ week, user_ids[] }`, rate-limited per member per day |
| `GET/PUT /settings` | owner, admin | Org settings |
| `GET/PUT /members/:teamMemberId/settings` | owner, admin | Hours override, exempt |
| `GET/POST/DELETE /members/:teamMemberId/approvers` | Team Lead of member, admin | Optional approvers |
| `GET /compliance?week=` | owner, admin | Counts by team and status |

### Jobs

A new `src/cron_jobs/timesheet-deadlines-job.ts` runs every 15 minutes. For each enabled org it finds weeks whose submission or approval deadline passed since the last run (in the org timezone), sends the member and approver reminders, and records `reminded` events so nothing is sent twice. Socket.IO events (`timesheet:updated`) refresh open queues and grids live.

## Notifications and reminders

Every event creates an in-app notification. Emails go out only while the org's email switch is on \[3.1.9\]; members can mute non-required emails in their notification settings, but rejection emails always send. Week ranges in emails use the org's week, e.g. "Sat 14 Nov to Fri 20 Nov 2026".

| Trigger | To | Email subject | Body (BRD wording kept) |
| --- | --- | --- | --- |
| Member submits | All assigned approvers | {Member} submitted a timesheet | "{Member} submitted a weekly timesheet for {range}. Pending your approval." \[3.1.10\] |
| Submission deadline passes, week not submitted | Member | Reminder: submit your timesheet | "Your weekly timesheet for {range} is still pending submission." \[3.1.13\] |
| Approver presses Remind | Member | Same as above, from {Approver} | Same text, plus the approver's name \[3.2.13\] |
| Approver rejects | Member | Your timesheet was rejected | "Your weekly timesheet for {range} was rejected by {Approver}." + the reason \[3.2.11\] |
| Approver approves | Member | In-app only by default | Optional email per org |
| Approval deadline passes with weeks pending | Each approver, one digest | {N} timesheets waiting for your review | List of "{Member}'s weekly timesheet for {range}" \[3.2.19\] |
| Admin reopens | Member and approvers | Timesheet reopened | Who reopened and why |

Email templates go in `worklenz-email-templates/` next to the existing ones, with all strings in the backend locale files. Reminder emails carry a deep link to the exact week.

## Permissions

No new role. Rights come from the existing team roles, the reporting line and the optional-approver list.

| Action | Owner | Admin | Team Lead | Member | Guest |
| --- | --- | --- | --- | --- | --- |
| Fill and submit own timesheet | Yes, unless exempt | Yes, unless exempt | Yes | Yes | No |
| Approve or reject a member's week | Yes, all | Yes, all | Their reports, plus members they are an optional approver for | Only as an optional approver | No |
| Add or remove optional approvers | All members | All members | Their reports | No | No |
| Reopen an approved week | Any age | Any age | Within the back window | No | No |
| Change org settings, hours overrides, exemptions | Yes | Yes | No | No | No |
| See compliance across teams | Yes | Yes | Their reports | No | No |
| Approve own week | No | No | No | No | No |

A Team Lead's own week goes to the Team Lead they report to, or to the fallback approver. Nobody can approve their own week, even an owner, unless they are the only owner and admin in the org, in which case their week is auto-approved and marked so.

## Reporting impact

With "Reports count approved time only" on, every report that sums logged time filters to entries in Approved weeks \[3.2.16\]. Weeks still unsubmitted or unapproved after the back window drop out for good \[3.2.21\]; inside the window they show as pending.

- **One filter, one place.** Add an `approvedOnly` option to `controllers/reporting/time-logs-query-builder.ts` that joins `timesheets` on member and week and keeps `status = 'approved'`. Reporting time logs, members time, projects time, estimated vs actual, overview exports, team-lead reports and project finance all read through it or need the same join.
- **Exempt members** count as approved, so turning the toggle on never hides an owner's or contractor's time.
- **Label it.** Report headers show "Approved time only" with a count of pending hours, and owners and admins get a switch to view all logged time. Exports carry the same label in the file name and first row.
- **Excluded from the filter:** the task drawer's time log list, a project's Time Entries page and live timers always show all time, because people need to see what they logged.
- **New report: Timesheet compliance.** For a week range: members, submitted on time, late, missing, approved, rejected, and average approval lag, by team. This is the screen admins will use to show the client's leadership adoption, and the one we use for success metrics.
- **Performance.** Add an index on `timesheets (organization_id, week_start, status)`. The time-logs query builder already filters by user and date; the join is on (`user_id`, `week_start`).

## Pricing and packaging

Decided 16 Dec 2026: approvals are Business only ($10 per user per month, annual). There is no Pro add-on; Pro teams that want approvals upgrade.

One correction to the earlier plan: basic time logging is not free today. `time_logging` and `live_timer` sit at Pro in `shared/entitlements/feature-registry.ts`, matching the public pricing page. So the ladder is Free (no time tracking), Pro (time logging, My Timesheet grid and self-submission without approval), Business (approvals, reminders, approved-only reports, compliance report).

| Product | Plan with timesheet approvals | Price per user per month, annual |
| --- | --- | --- |
| Clockify | Standard | $5.49 |
| **Worklenz (proposed)** | **Business** | **$10** |
| Harvest | Enterprise | $14 |
| Toggl Track | Premium | $18 |
| Teamwork.com | Optimize | Contact sales (Accelerate, one tier below, is $24.99) |

Packaging details:

- New feature key `timesheet_approvals: business({ alwaysEnforce: true })`. My Timesheet's grid view without approvals stays on `time_logging` (Pro).
- Self-hosted Business installs get it through their bundled Business entitlements, which is how the enterprise client receives it. The Community edition does not.
- AppSumo lifetime accounts: not included; they upgrade to Business like any Pro team.
- On Pro, show the Approvals tab and settings page as a locked preview with an upgrade prompt, like the Planner today. This is the main upgrade lever, so track its clicks.

Sources (checked 15 Dec 2026): [Teamwork.com pricing](https://www.teamwork.com/pricing.md), [Harvest vs Toggl Track](https://www.getharvest.com/comparisons/harvest-vs-toggl-track), [Clockify vs Toggl vs Harvest](https://clockify.me/blog/apps-tools/clockify-vs-toggl-vs-harvest/), [Worklenz pricing](https://worklenz.com/pricing).

## Rollout plan

Four phases, each behind the `timesheet_approvals` entitlement plus the org's own enabled switch, so nothing changes for existing customers until they turn it on.

1. **Build (about 5 to 6 weeks, one backend and one frontend developer).** Migration, service for week numbers, write guard, APIs, My Timesheet grid, Approvals tab, Settings page, emails, deadline job, approved-only filter. Gate: unit tests for the week maths (week start, timezone, holidays, time off, overrides) and integration tests for the lock, stale decisions and the job not double-sending.
2. **Design partner (2 weeks).** Ship to the enterprise client's self-hosted install with their settings. Gate: two full weekly cycles with no data fixes, and the client signs off against the BRD checklist.
3. **Cloud beta (3 to 4 weeks).** Enable for 10 to 20 Business workspaces that log time weekly, picked from usage data. Gate: at least 60% of invited members submit in week 3, and no P1 bugs open.
4. **General availability.** Turn on the upgrade preview for Pro, publish help articles and a comparison page against Teamwork, Harvest and Toggl, and announce in-app to admins of teams that log time.

Migration note: turning approvals on creates no back data. The first timesheet week is the week the org enabled it; earlier weeks are treated as approved for reporting so history does not vanish.

## Success metrics

| Metric | Definition | Target |
| --- | --- | --- |
| On-time submission rate | Weeks submitted by the deadline / weeks due, in orgs with approvals on | 80% by the 4th week after enabling |
| Logging completeness | Reported / required hours across submitted weeks | 95% or more |
| Approval lag | Median hours from submit to decision | Under 48 hours |
| Rejection rate | Rejected / decided weeks | Under 10% after week 4 (higher means the rules are unclear) |
| Adoption | Business workspaces with approvals on and at least one approved week in the last 30 days | 15% of Business workspaces that log time, 90 days after GA |
| Revenue | Pro to Business upgrades attributed to the feature (upgrade prompt source) | Tracked from GA; target set after the beta |
| Retention | 90-day logo retention of orgs using approvals vs similar Business orgs without | Higher, to confirm the feature makes Worklenz stickier |

Instrument the upgrade prompt, the enable toggle, submit, approve, reject, remind and reopen as product analytics events from the first build.

## Open questions

- [x] Timesheet scope. Decided by the client, 16 Dec 2026: one timesheet per person per organization, whatever the number of teams, practices or departments. Leave from any of the person's teams counts once.
- [x] Approver visibility. Decided 16 Dec 2026: an approver sees all of the person's entries for the week, including other teams' projects, with project and hours.
- [ ] Does "Count time off as reported time" match how the client records leave today, or do they log leave as time on a non-billable "Leave" task? The BRD's "reported time includes leave hours" fits either.
- [ ] Should rejecting an already approved week (BRD 3.2.8) be limited to the back window, as proposed, or allowed at any age?
- [ ] Pricing. Decided 16 Dec 2026: Business only, no Pro add-on.
- [ ] The client BRD also covers access levels, non-billable projects and master data. Those are separate PRDs; this one covers only timesheets.
