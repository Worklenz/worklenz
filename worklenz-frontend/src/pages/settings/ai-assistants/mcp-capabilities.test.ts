import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { MCP_CAPABILITIES } from './mcp-capabilities';

const toolsDir = resolve(process.cwd(), '../worklenz-backend/src/mcp/tools');

const serverTools = readdirSync(toolsDir)
  .map(file => readFileSync(resolve(toolsDir, file), 'utf8'))
  .flatMap(source =>
    [...source.matchAll(/name: "(\w+)",\s*scope: "(read|write)"/g)].map(([, name, scope]) => ({
      name,
      scope,
    }))
  );

describe('MCP capabilities', () => {
  it('describes every tool the server offers, and no others', () => {
    const described = MCP_CAPABILITIES.flatMap(capability => capability.tools);

    expect(serverTools.length).toBeGreaterThan(0);
    expect([...described].sort()).toEqual(serverTools.map(tool => tool.name).sort());
  });

  it('marks a goal as read and write exactly when it needs a write tool', () => {
    for (const capability of MCP_CAPABILITIES) {
      const needsWrite = serverTools.some(
        tool => tool.scope === 'write' && capability.tools.includes(tool.name)
      );
      expect([capability.key, capability.access]).toEqual([
        capability.key,
        needsWrite ? 'write' : 'read',
      ]);
    }
  });
});
