import { defineTool } from "./types";

interface ITimeSummary {
  today_hours: number | string | null;
  this_week_hours: number | string | null;
  this_month_hours: number | string | null;
  total_hours: number | string | null;
  today_seconds?: number | null;
  this_week_seconds?: number | null;
  this_month_seconds?: number | null;
  total_seconds?: number | null;
}

const secondsToHours = (s: number | string | null | undefined): number | null => {
  const n = Number(s);
  return isNaN(n) ? null : Math.round((n / 3600) * 100) / 100;
};

export const getMyTime = defineTool({
  name: "get_my_time",
  scope: "read",
  title: "Get my time",
  description:
    "Returns the time you have logged in Worklenz: totals for today, this week, this month and all time. " +
    "Hours are shown to two decimal places.",
  inputSchema: {},
  run: async ({ api }) => {
    const summary = await api.get<ITimeSummary>("/api/v1/task-time-log/my-summary");

    // The endpoint may return seconds or pre-formatted hours depending on the server version.
    const toHours = (hoursField: unknown, secondsField: unknown): number | null => {
      if (secondsField !== undefined && secondsField !== null) return secondsToHours(secondsField as number);
      return secondsToHours(hoursField as number);
    };

    return {
      data: {
        today_hours:      toHours(summary?.today_hours,      summary?.today_seconds),
        this_week_hours:  toHours(summary?.this_week_hours,  summary?.this_week_seconds),
        this_month_hours: toHours(summary?.this_month_hours, summary?.this_month_seconds),
        total_hours:      toHours(summary?.total_hours,      summary?.total_seconds),
        note: "Hours reflect only time logged under your own account.",
      },
    };
  },
});
