export type McpScope = "read" | "write";

export interface IMcpAuth {
  connectionId: string;
  userId: string;
  teamId: string;
  organizationId: string;
  scopes: McpScope[];
  clientName: string;
}
