// Publish-time invariants that otherwise only fail once a tag exists: plugin
// mcpServers key, npx launcher, server.json description cap and schema, the
// mcpb manifest schema, the manifest tool roster, and release-please's
// extra-files registration of every version-bearing file.
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import {
  checkManifestRoster,
  checkPackaging,
  checkReleaseFiles,
  listRegisteredTools,
} from '@chrischall/mcp-utils/test';
import { AllTrailsClient } from '../src/client.js';
import { registerTrailTools } from '../src/tools/trails.js';
import { registerExploreTools } from '../src/tools/explore.js';
import { registerUserTools } from '../src/tools/user.js';
import { registerHealthcheckTools } from '../src/tools/healthcheck.js';

const ROOT = join(import.meta.dirname, '..');

describe('packaging', () => {
  it('package.json, plugin, .mcp.json, server.json and manifest.json pass the fleet checks', () => {
    expect(checkPackaging({ root: ROOT })).toEqual([]);
  });

  it('release-please bumps every version-bearing file', () => {
    expect(checkReleaseFiles({ root: ROOT, versionFiles: ['src/index.ts'] })).toEqual([]);
  });

  it('manifest.json lists exactly the served tools', async () => {
    const client = new AllTrailsClient();
    const tools = await listRegisteredTools(
      [registerTrailTools, registerExploreTools, registerUserTools, registerHealthcheckTools].map(
        (register) => (server: Parameters<typeof register>[0]) => register(server, client),
      ),
    );
    expect(checkManifestRoster({ root: ROOT, registered: tools })).toEqual([]);
  });
});
