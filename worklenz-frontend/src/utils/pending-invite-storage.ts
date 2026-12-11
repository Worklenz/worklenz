/** Invitations parked in localStorage until a seat is freed. */

export const PENDING_TEAM_INVITE_KEY = 'pendingTeamInvite';
export const PENDING_PROJECT_INVITE_KEY = 'pendingProjectInvite';

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface IParkedInvite<T> {
  teamId: string;
  savedAt: number;
  invite: T;
}

export const parkInvite = <T>(key: string, invite: T, teamId?: string, savedAt = Date.now()) => {
  if (!teamId) return;
  const parked: IParkedInvite<T> = { teamId, savedAt, invite };
  localStorage.setItem(key, JSON.stringify(parked));
};

/**
 * Returns the invitation parked for this team. Unreadable and expired entries are
 * deleted; an entry that belongs to another team is left for that team.
 */
export const readParkedInvite = <T>(key: string, teamId?: string): IParkedInvite<T> | null => {
  const stored = localStorage.getItem(key);
  if (!stored) return null;

  try {
    const parked = JSON.parse(stored) as IParkedInvite<T>;
    if (!parked?.teamId || !parked.invite || !(Date.now() - parked.savedAt < MAX_AGE_MS)) {
      localStorage.removeItem(key);
      return null;
    }
    return parked.teamId === teamId ? parked : null;
  } catch {
    localStorage.removeItem(key);
    return null;
  }
};
