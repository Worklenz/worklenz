# Timesheet approvals build tasks

Dec 16, 2026 · @Someone

The build tasks for [Timesheet approvals](https://claude.ai/artifact/9atKg3a5pXS7uD19w7cC12), in rough build order. FR numbers refer to the PRD. Estimates are in developer days and are a first guess for the team to adjust.

## Backend

| ID | Task | Depends on | Days | PRD ref |
| --- | --- | --- | --- | --- |
| BE-1 | Migration in `database/pg-migrations`: `timesheet_settings`, `timesheet_member_settings`, `timesheet_approvers`, `timesheets` (unique user, org, week), `timesheet_events`, status enum, index on (org, week, status) | none | 1.5 | Data model |
| BE-2 | Register `timesheet_approvals: business({ alwaysEnforce: true })` in `feature-registry.ts`; gate every new route with it | none | 0.5 | Pricing |
| BE-3 | Week service: week start from org setting and timezone; required hours (target or override, minus holidays on working days, share logic with the capacity function); reported hours across all of the person's teams plus time off from any team, each day once | BE-1 | 3 | FR-1 to FR-4 |
| BE-4 | Approver resolution: Team Leads from `reports_to_member_id` in every team, optional approvers, fallback to owners and admins, no self-approval | BE-1 | 1.5 | FR-13 to FR-15, Permissions |
| BE-5 | Write guard `assertWeekEditable` in work-log create, update, delete, split and timer stop; 409 `TIMESHEET_LOCKED` | BE-3 | 1.5 | Write guard |
| BE-6 | Member APIs: get my week (grid, leave row, holidays, events), submit with strict-submit check, recall; window limits | BE-3, BE-5 | 2 | FR-5 to FR-12 |
| BE-7 | Approver APIs: queue incl. not-submitted rows, week detail, approve, reject with reason, bulk approve, reopen, remind (once per day); version check against stale decisions | BE-4, BE-6 | 3 | FR-16 to FR-21 |
| BE-8 | Settings APIs: org settings, member overrides and exemptions, optional approvers (Team Lead or admin) | BE-1, BE-4 | 1.5 | Settings model |
| BE-9 | Event log writes for every status change, reopen, reminder and approver change; feed the activity log export | BE-6, BE-7 | 1 | FR-22 |
| BE-10 | Email templates and in-app notifications for submit, reject, approve, reopen, member reminder, approver digest; respect the org email switch; i18n keys | BE-7 | 2 | Notifications |
| BE-11 | `timesheet-deadlines-job.ts`: every 15 minutes, per org timezone, member and approver reminders, no double sends | BE-10 | 1.5 | Jobs |
| BE-12 | Socket.IO `timesheet:updated` events for grid and queue | BE-7 | 0.5 | Jobs |
| BE-13 | `approvedOnly` filter in `time-logs-query-builder.ts`, wired into time, member, project, estimated vs actual, overview export, team-lead and finance reports; exempt members count as approved; weeks before enablement count as approved | BE-1 | 3 | Reporting impact |
| BE-14 | Timesheet compliance report endpoint (on time, late, missing, approved, rejected, approval lag, by team) | BE-7 | 1.5 | Reporting impact |
| BE-15 | Product analytics events: enable, submit, approve, reject, remind, reopen, upgrade prompt | BE-6, BE-7 | 0.5 | Success metrics |

| ID | Task | Depends on | Days | PRD ref |
| --- | --- | --- | --- | --- |
| BE-16 | Bulk time-log endpoint: create, update and delete many entries in one transaction; apply daily limit, backdate, project date and lock rules per cell; return per-cell errors | BE-5 | 2 | FR-7b |

Backend total: about 26 days, including the bulk time-log endpoint (BE-16).

## Frontend

| ID | Task | Depends on | Days | PRD ref |
| --- | --- | --- | --- | --- |
| FE-1 | API service and Redux slice for timesheets; route `home/my-timesheet`; "My Timesheet" item in the Home sidebar for non-guests when enabled | BE-6 | 1 | FR-6 |
| FE-2 | My week: week picker with back and forward limits, Required, Reported and Available cards, status badge, rejected-week banner | FE-1 | 2 | FR-2 to FR-4, FR-8, FR-12 |
| FE-3 | Weekly grid: task rows grouped by project with team label, day columns with holiday header, Leave row, daily and week totals; cells edit through the existing time-log APIs; add task row, copy last week | FE-2, BE-5 | 4 | FR-7 |
| FE-4 | Submit with optional note, disabled state and hint under strict submit, recall, read-only and locked states, `TIMESHEET_LOCKED` handling in the task drawer and timers | FE-3 | 1.5 | FR-5, FR-9 to FR-11 |
| FE-5 | Approvals tab, shown only to approvers: status filter chips with counts, queue table with not-submitted rows, bulk approve, remind | BE-7 | 2.5 | FR-16, FR-17, FR-20 |
| FE-6 | Week detail panel: hours by day, by task (other teams included), member note, approve, reject with required reason, reopen, event timeline, manage optional approvers | FE-5 | 2.5 | FR-14, FR-18, FR-19, FR-22 |
| FE-7 | Settings > Timesheets page (all org settings) and member exceptions table; owner and admin only | BE-8 | 2.5 | Settings model |
| FE-8 | Locked preview with upgrade prompt on Pro for the Approvals tab and Settings page | BE-2 | 0.5 | Pricing |
| FE-9 | "Approved time only" label and view-all switch on reports and exports; Timesheet compliance report page | BE-13, BE-14 | 2 | Reporting impact |
| FE-10 | Loading, empty and error states, dark theme, mobile layout and i18n keys with `defaultValue` for all new screens | FE-2 to FE-9 | 1.5 | AGENTS.md, DESIGN.md |

| ID | Task | Depends on | Days | PRD ref |
| --- | --- | --- | --- | --- |
| FE-11 | Individual entry: cell side panel with the day's entries (edit, delete) and add form (Duration or Time range, description, billable); inline typing with Tab; "+ Log time" with project, task and date pickers | FE-3 | 2.5 | FR-7a |
| FE-12 | Bulk entry dialog: editable week table, add row, copy last week, add assigned tasks, live daily totals and required-hours check, save all | FE-3, BE-16 | 2.5 | FR-7b |

Frontend total: about 25 days, including time entry (FE-11, FE-12). Mockups: [Timesheet approvals mockups](https://claude.ai/artifact/9ueGUrVzpp4mVE7Am4dCGQ).

## QA, rollout and launch

| ID | Task | Depends on | Days | PRD ref |
| --- | --- | --- | --- | --- |
| QA-1 | Unit tests for week maths: week start day, timezones, holidays on working and non-working days, time off across teams counted once, part-time override, exempt | BE-3 | 1.5 | Rollout phase 1 |
| QA-2 | Integration tests: lock on submit and approve, recall, stale decision refused, first decision wins, no self-approval, reminder job sends once | BE-7, BE-11 | 2 | Rollout phase 1 |
| QA-3 | Reporting reconciliation: approved-only totals match approved weeks; reports unchanged when the setting is off | BE-13 | 1 | Reporting impact |
| QA-4 | End-to-end pass of the client BRD checklist (FR 3.1.1 to 3.2.21) with the client's settings | FE-10 | 1 | Rollout phase 2 |
| REL-1 | Ship to the client's self-hosted install; run two weekly cycles; collect sign-off | QA-4 | 2 weeks elapsed | Rollout phase 2 |
| REL-2 | Cloud beta for 10 to 20 Business workspaces that log time weekly | REL-1 | 3 to 4 weeks elapsed | Rollout phase 3 |
| REL-3 | Help articles, comparison page against Teamwork, Harvest and Toggl, in-app announcement to admins | REL-2 | 2 | Rollout phase 4 |

With one backend and one frontend developer working in parallel, build and test take about 5 to 6 weeks, before the client pilot and beta.
