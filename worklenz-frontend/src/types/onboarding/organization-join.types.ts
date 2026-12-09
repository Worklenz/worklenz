export interface IDiscoverableOrganization {
  organization_id: string;
  organization_name: string;
  join_policy: 'REQUEST';
  member_count: number;
  request_pending: boolean;
}

export interface IOrganizationDiscovery {
  email_verified: boolean;
  organizations: IDiscoverableOrganization[];
}

export interface IJoinOrganizationRequest {
  organization_id: string;
}
