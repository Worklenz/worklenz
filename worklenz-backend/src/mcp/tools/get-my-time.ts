import { defineTool } from "./types";

interface ITimeSummary {
  today_total?: number | string | null;
  week_total?: number | string | null;
  month_total?: number | string | null;
  all_time_total?: number | string | null;
  today_hours?: number | string | null;
  this_week_hours?: number | string | null;
  this_month_hours?: number | string | null;
  total_hours?: number | string | null;
  today_seconds?: number | null;
  this_week_seconds?: number | null;
  this_month_seconds?: number | null;
  total_seconds?: number | null;
}

const secondsToHours = (s: number | string | null | undefined): number | null => {
  if (s === null || s === undefined) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round((n / 3600) * 100) / 100 : null;
};

export const getMyTime = defineTool({
  name: "get_my_time",
  scope: "read",
  title: "Get my time",
  description:
    "Returns the time you have logged in Worklenz: totals for today and this week (plus month and all-time when available). " +
    "Hours are shown to two decimal places.",
  inputSchema: {},
  run: async ({ api }) => {
    const summary = await api.get<ITimeSummary>("/api/v1/task-time-log/my-summary");

    const toHours = (...candidates: unknown[]): number | null => {
      for (const value of candidates) {
        if (value !== undefined && value !== null) {
          return secondsToHours(value as number | string);
        }
      }
      return null;
    };

    return {
      data: {
        today_hours:      toHours(summary?.today_total,    summary?.today_seconds,      summary?.today_hours),
        this_week_hours:  toHours(summary?.week_total,     summary?.this_week_seconds,  summary?.this_week_hours),
        this_month_hours: toHours(summary?.month_total,    summary?.this_month_seconds, summary?.this_month_hours),
        total_hours:      toHours(summary?.all_time_total, summary?.total_seconds,      summary?.total_hours),
        note: "Hours reflect only time logged under your own account.",
      },
    };
  },
});
