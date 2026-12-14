export type McpInstallClient = 'claude' | 'cursor' | 'vscode';

/** Links that open an app's "add MCP server" screen with the Worklenz details filled in. */
export const mcpInstallLink = (client: McpInstallClient, mcpUrl: string): string => {
  switch (client) {
    case 'claude':
      return `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Worklenz&connectorUrl=${encodeURIComponent(mcpUrl)}`;
    case 'cursor':
      return `cursor://anysphere.cursor-deeplink/mcp/install?name=worklenz&config=${encodeURIComponent(btoa(JSON.stringify({ url: mcpUrl })))}`;
    case 'vscode':
      return `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: 'worklenz', type: 'http', url: mcpUrl }))}`;
  }
};
