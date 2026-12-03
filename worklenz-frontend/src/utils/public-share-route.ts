/**
 * A shared document's address contains its access token, so analytics, error reporting
 * and session replay stay off on that route.
 */
export const isPublicShareRoute = (pathname: string = window.location.pathname): boolean =>
  pathname.startsWith('/docs/share/');
