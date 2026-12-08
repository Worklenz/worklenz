export function isReadOnlyAssignmentError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "WL403";
}

export const readOnlyAssignmentError = {
  error: true,
  error_code: "MEMBER_READ_ONLY",
  message: "Read-only members cannot receive new task assignments."
};
