import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { McpServer } from '@modelcontextprotocol/server';
import {
  createTestHarness,
  expectMintHintContract,
  listRegisteredTools,
  mintHintReport,
  type ListedTool,
} from '@chrischall/mcp-utils/test';
import { AllTrailsClient } from '../../src/client.js';
import { registerTrailTools } from '../../src/tools/trails.js';
import { registerExploreTools } from '../../src/tools/explore.js';
import { registerUserTools } from '../../src/tools/user.js';
import { registerHealthcheckTools } from '../../src/tools/healthcheck.js';
import { briefFeedLine, briefFeedLines } from '../../src/tools/_shared.js';

/**
 * Context-group hints (`_meta.mint`, the mcp-host context-groups contract),
 * read off `tools/list` — what a host actually sees. The rules are the
 * mcp-utils kit's; the intent table below is this repo's decision.
 */

/** The intent every tool declares — this table is the assertion. */
const EXPECTED_BY_INTENT: Record<string, string[]> = {
  lookup: [
    'alltrails_get_trail',
    'alltrails_get_trail_reviews',
    'alltrails_get_trail_photos',
    'alltrails_get_trail_weather',
    'alltrails_get_trail_gpx',
    'alltrails_search',
    'alltrails_resolve_location',
    'alltrails_get_profile',
    'alltrails_list_user_lists',
    'alltrails_get_list_items',
    'alltrails_list_completed_trails',
  ],
  'whats-new': ['alltrails_get_activity_feed'],
};

function makeClient(): AllTrailsClient {
  return new AllTrailsClient();
}

const REGISTRARS = [registerTrailTools, registerExploreTools, registerUserTools, registerHealthcheckTools];

async function served(client: AllTrailsClient = makeClient()) {
  return createTestHarness((server) => {
    for (const register of REGISTRARS) register(server, client);
  });
}

async function listed(): Promise<ListedTool[]> {
  const client = makeClient();
  return listRegisteredTools(REGISTRARS.map((register) => (server: McpServer) => register(server, client)));
}

afterEach(() => vi.restoreAllMocks());

describe('_meta.mint on tools/list', () => {
  it('every hint meets the host contract: one travel domain, healthcheck alone unhinted', async () => {
    expectMintHintContract(await listed(), { prefix: 'alltrails', domain: 'travel' });
  });

  it('declares the intent table, so a new tool cannot skip the decision', async () => {
    const { byIntent, missing } = mintHintReport(await listed(), { prefix: 'alltrails', domain: 'travel' });
    expect(missing).toEqual([]);
    expect(
      Object.fromEntries(Object.entries(byIntent).map(([intent, names]) => [intent, [...names].sort()])),
    ).toEqual(Object.fromEntries(Object.entries(EXPECTED_BY_INTENT).map(([intent, names]) => [intent, [...names].sort()])));
  });

  it('leaves only the mcp-utils healthcheck unhinted', async () => {
    const unhinted = (await listed()).filter((t) => !(t._meta as { mint?: unknown } | undefined)?.mint).map((t) => t.name);
    expect(unhinted).toEqual(['alltrails_healthcheck']);
  });

  it('marks one canonical read: the activity feed for whats-new', async () => {
    expect(mintHintReport(await listed(), { prefix: 'alltrails' }).canonical).toEqual(['alltrails_get_activity_feed']);
  });

  it('the canonical feed names no subject (there is no listable set) and takes no range', async () => {
    const feed = (await listed()).find((t) => t.name === 'alltrails_get_activity_feed')!;
    const mint = (feed._meta as { mint: Record<string, unknown> }).mint;
    expect(mint).not.toHaveProperty('subject');
    expect(mint).not.toHaveProperty('when');
    expect((feed.inputSchema?.properties?.view as { enum?: unknown[] }).enum).toEqual(['compact', 'full', 'brief']);
  });
});

describe('alltrails_get_activity_feed view:"brief"', () => {
  const page = {
    sections: [
      {
        section_type: 'feed-item',
        itemData: {
          itemType: 'activity:created',
          timestamp: '2026-06-25T13:38:58.000Z',
          description: '<p>Hiked <a href="/trail/x">Example Ridge Loop</a></p>',
          user: { firstName: 'Sam', lastName: 'Example' },
          trail: { id: 1, name: 'Example Ridge Loop' },
        },
      },
      {
        section_type: 'feed-item',
        itemData: {
          itemType: 'review:created',
          timestamp: null,
          user: { firstName: 'Alex', lastName: 'Sample' },
          trail: { id: 2, name: `A ${'very '.repeat(40)}long trail name` },
        },
      },
      { section_type: 'feed-item', itemData: { itemType: null } },
      { section_type: 'banner' },
    ],
    pageInfo: { hasNextPage: true, nextCursor: 'c2' },
  };

  beforeEach(() => vi.stubEnv('MCP_USER_TZ', 'America/New_York'));
  afterEach(() => vi.unstubAllEnvs());

  async function callBrief(args: Record<string, unknown>, body: unknown = page) {
    const client = makeClient();
    const request = vi.spyOn(client, 'request').mockImplementation(async (_m: string, path: string) =>
      path === '/api/alltrails/me' ? { users: [{ id: 12 }] } : body,
    );
    const h = await served(client);
    const result = await h.client.callTool({ name: 'alltrails_get_activity_feed', arguments: args });
    await h.close();
    const text = (result.content as Array<{ type: string; text: string }>)[0].text;
    return { request, text };
  }

  /** The brief answer's lines, read out of the untrusted-data envelope. */
  function envelopeOf(text: string): { untrusted_content: boolean; note: string; data: string[] } {
    expect(text).not.toContain('\n');
    expect(Object.keys(JSON.parse(text))).toEqual(['untrusted_content', 'note', 'data']);
    return JSON.parse(text);
  }

  it('answers one line per item, ≤ 120 chars, shaped "title — <ISO date | no date> — <status>"', async () => {
    const { text } = await callBrief({ userId: '12', feed: 'timeline', view: 'brief' });
    const lines = envelopeOf(text).data.filter((l) => !l.startsWith('-- '));
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(120);
      expect(line).toMatch(/^.+ — (\d{4}-\d{2}-\d{2}|no date) — \S.*$/);
    }
    // The date slot is the item's calendar date in the user's zone (MCP_USER_TZ), never a raw timestamp.
    expect(lines[0]).toBe('Sam Example: Hiked Example Ridge Loop — 2026-06-25 — recorded');
    expect(lines[1]).toMatch(/^Alex Sample: A very .*… — no date — reviewed$/);
    expect(lines[2]).toBe('(untitled) — no date — posted');
  });

  it('fences the lines in the untrusted-data envelope, the note naming who wrote them', async () => {
    const { text } = await callBrief({ userId: '12', feed: 'timeline', view: 'brief' });
    const env = envelopeOf(text);
    expect(env.untrusted_content).toBe(true);
    expect(env.note).toMatch(/^Feed posts, names and trail names are written by AllTrails members\. /);
    expect(Array.isArray(env.data)).toBe(true);
  });

  it('says "-- more" when AllTrails reports another page', async () => {
    const { text } = await callBrief({ userId: '12', feed: 'timeline', view: 'brief' });
    expect(envelopeOf(text).data.at(-1)).toBe('-- more');
  });

  it('adds no note when the page is the last', async () => {
    const { text } = await callBrief({ userId: '12', feed: 'timeline', view: 'brief' }, {
      sections: [{ itemData: { trail: { name: 'Loop' } } }],
      pageInfo: { hasNextPage: false },
    });
    expect(envelopeOf(text).data).toEqual(['Loop — no date — posted']);
  });

  it('briefFeedLines is the page → item lines step (the notes are added around them)', () => {
    expect(briefFeedLines({ sections: [{ itemData: { trail: { name: 'Loop' } } }, { section_type: 'banner' }] })).toEqual([
      'Loop — no date — posted',
    ]);
    expect(briefFeedLines(undefined)).toEqual([]);
  });

  it.each([
    ['-- none', '\\-- none — no date — posted'],
    ['\\x', '\\\\x — no date — posted'],
  ])('escapes a title starting with "-- " or "\\" with one backslash (%j)', (name, expected) => {
    expect(briefFeedLine({ trail: { name } })).toBe(expected);
  });

  it('cuts a line to ≤ 120 chars as a whole, even when the status is long', () => {
    const line = briefFeedLine({
      itemType: `x:${'y'.repeat(150)}`,
      timestamp: '2026-06-25T13:38:58.000Z',
      trail: { name: `A ${'very '.repeat(20)}long trail name` },
    });
    expect(line.length).toBeLessThanOrEqual(120);
    expect(line).toMatch(/^A very .*… — 2026-06-25 — x:y+…$/);
  });

  it('reads the timeline (people you follow) when no feed is named, never the directory', async () => {
    const { request } = await callBrief({ userId: '12', view: 'brief' });
    expect(request).toHaveBeenCalledWith('GET', '/api/alltrails/community/blazes/v0/users/12/feeds/timeline');
  });

  it('keeps view out of the request', async () => {
    const { request } = await callBrief({ view: 'brief' });
    for (const call of request.mock.calls) expect(JSON.stringify(call)).not.toContain('brief');
  });

  it('shows an unknown item type as AllTrails names it', () => {
    expect(briefFeedLine({ itemType: 'badge:earned', trail: { name: 'Example Loop' } })).toBe(
      'Example Loop — no date — badge:earned',
    );
  });

  it.each([[{ sections: [] }], [null]])('answers the single note "-- none" when the feed is empty (%j)', async (body) => {
    const client = makeClient();
    vi.spyOn(client, 'request').mockResolvedValue(body);
    const h = await served(client);
    const result = await h.client.callTool({
      name: 'alltrails_get_activity_feed',
      arguments: { userId: '12', view: 'brief' },
    });
    await h.close();
    expect(envelopeOf((result.content as Array<{ text: string }>)[0].text).data).toEqual(['-- none']);
  });
});
