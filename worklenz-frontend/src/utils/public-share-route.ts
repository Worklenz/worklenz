/**
 * A shared document's address contains its access token, so analytics, error reporting
 * and session replay stay off on that route. Routes match case-insensitively, so this does too.
 */
export const isPublicShareRoute = (pathname: string = window.location.pathname): boolean =>
  /^\/docs\/share\//i.test(pathname);
