/** Sent only when an Owner or Admin asked for all logged time, so other requests are as they were. */
export const showAllTimeParams = (showAll?: boolean) => (showAll ? { show_all_time: true } : {});
