import { describe, expect, it } from 'vitest';

import { mcpInstallLink } from './mcp-install-links';

const url = 'https://api.example.com/mcp';

describe('mcpInstallLink', () => {
  it('passes the server URL to Claude', () => {
    const link = new URL(mcpInstallLink('claude', url));

    expect(link.origin).toBe('https://claude.ai');
    expect(link.searchParams.get('connectorUrl')).toBe(url);
  });

  it('passes the server configuration to Cursor as base64', () => {
    const link = mcpInstallLink('cursor', url);
    const config = new URLSearchParams(link.split('?')[1]).get('config') as string;

    expect(link.startsWith('cursor://anysphere.cursor-deeplink/mcp/install?name=worklenz&')).toBe(
      true
    );
    expect(JSON.parse(atob(config))).toEqual({ url });
  });

  it('passes the server configuration to VS Code as encoded JSON', () => {
    const [scheme, payload] = mcpInstallLink('vscode', url).split('?');

    expect(scheme).toBe('vscode:mcp/install');
    expect(JSON.parse(decodeURIComponent(payload))).toEqual({
      name: 'worklenz',
      type: 'http',
      url,
    });
  });
});
