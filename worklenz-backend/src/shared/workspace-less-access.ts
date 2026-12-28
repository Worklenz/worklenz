/**
 * What a signed-in user with no workspace yet (needs_workspace) may call: account setup, joining,
 * and accepting an invitation. Everything else needs a team.
 */
const ALLOWED_PREFIXES = [
  "/settings/setup",
  "/settings/profile",
  "/onboarding/account-setup",
  "/onboarding/discover",
  "/onboarding/join",
  "/onboarding/accept-invitation",
  "/project-templates/worklenz-templates",
  "/teams/invites",
];

/** Single routes that are allowed for one method only. */
const ALLOWED_ROUTES: ReadonlyArray<{ method: string; path: RegExp }> = [
  // The language menu on the setup screen.
  { method: "PUT", path: /^\/timezones\/?$/ },
  // Opening and accepting a shared team or project invitation link.
  { method: "GET", path: /^\/(team|project)-members\/invitation-link\/validate\/[^/]+$/ },
  { method: "POST", path: /^\/(team|project)-members\/invitation-link\/accept\/[^/]+$/ },
];

export function isWorkspaceLessAllowedPath(path: string, method: string): boolean {
  if (ALLOWED_ROUTES.some(route => route.method === method && route.path.test(path))) return true;
  if (method !== "GET" && method !== "POST") return false;
  return ALLOWED_PREFIXES.some(prefix => path === prefix || path.startsWith(`${prefix}/`));
}
