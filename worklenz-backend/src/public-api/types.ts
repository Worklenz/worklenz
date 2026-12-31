import { PublicApiScope } from "./config";

export interface IPublicApiAuth {
  apiKeyId: string;
  userId: string;
  teamId: string;
  organizationId: string;
  scopes: PublicApiScope[];
  keyName: string;
  keyPrefix: string;
}
