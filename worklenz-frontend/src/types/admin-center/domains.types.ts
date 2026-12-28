export type DomainVerificationMethod = 'DNS_TXT';
export type DomainStatus = 'PENDING' | 'VERIFIED' | 'FAILED';
export type DomainJoinPolicy = 'OFF' | 'REQUEST';

export interface IDomainDnsRecord {
  name: string;
  type: 'TXT';
  value: string;
}

export interface IOrganizationDomain {
  id: string;
  domain: string;
  verification_method: DomainVerificationMethod;
  status: DomainStatus;
  join_policy: DomainJoinPolicy;
  verified_at: string | null;
  last_checked_at: string | null;
  check_expires_at: string;
  created_at: string;
  dns_record: IDomainDnsRecord | null;
}

export interface IAddDomainRequest {
  domain: string;
  verification_method: DomainVerificationMethod;
}

export interface IJoinRequest {
  id: string;
  email: string;
  status: string;
  created_at: string;
  decided_at: string | null;
  name: string | null;
  email_verified: boolean;
  /** The team an approval adds them to: the admin's current team when the list was loaded. */
  target_team_id: string | null;
  target_team_name: string | null;
}
