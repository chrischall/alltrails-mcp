// Every `// x-release-please-version` literal in src/ must equal package.json's
// version — release-please only bumps what extra-files registers, so a drifted
// marker ships the wrong self-reported version and bridge identity.
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { versionSyncTest } from '@chrischall/mcp-utils/test';

const ROOT = join(import.meta.dirname, '..');

describe('version sync', () => {
  it('every `x-release-please-version` annotation matches package.json', () => {
    expect(versionSyncTest({ srcDir: join(ROOT, 'src'), pkgPath: join(ROOT, 'package.json') })).toEqual([]);
  });
});
