// The npm bin boots with node_modules and the .mcpb bundle boots WITHOUT them,
// and both answer tools/list — with no AllTrails tab or bridge configured, since
// the bridge only binds on the first tool call.
import { join } from 'node:path';
import { defineServerBootSuite } from '@chrischall/mcp-utils/test';

defineServerBootSuite({
  root: join(import.meta.dirname, '..'),
  minTools: 13,
  mustInclude: ['alltrails_healthcheck', 'alltrails_search', 'alltrails_get_activity_feed'],
  // An isolated port, so a boot never touches a live fleet bridge.
  env: { ALLTRAILS_WS_PORT: '39917' },
  blankEnv: ['ALLTRAILS_USER_ID'],
});
