export interface IDiscoverableOrganization {
  organization_id: string;
  organization_name: string;
  join_policy: 'REQUEST';
  member_count: number;
  request_pending: boolean;
  /** An admin declined a request recently; a new one is not accepted yet. */
  request_declined?: boolean;
}

/** An invitation sent to the user's verified email that they have not accepted yet. */
export interface IPendingSignupInvitation {
  team_member_id: string;
  team_name: string;
  team_owner: string | null;
}

export interface IOrganizationDiscovery {
  email_verified: boolean;
  invitations: IPendingSignupInvitation[];
  organizations: IDiscoverableOrganization[];
}

export interface IJoinOrganizationRequest {
  organization_id: string;
}

export interface IAcceptSignupInvitationRequest {
  team_member_id: string;
}
