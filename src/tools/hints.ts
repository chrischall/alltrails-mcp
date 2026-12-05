import { mintMeta } from '@chrischall/mcp-utils/mint';

/**
 * `_meta.mint` hints (the mcp-host context-groups contract, held in
 * `@chrischall/mcp-utils/mint`): which canonical group a tool belongs to, what
 * kind of ask it answers, and the everyday words its name and description
 * lack. Inert data to any other client.
 *
 * Every AllTrails tool is in the `travel` group. AllTrails has no listable set
 * of the person's subjects (no children, properties or accounts — only the one
 * signed-in user), so no hint names a `subject`, and no read takes a date
 * range, so none names `when`.
 */
export const travelMeta = mintMeta('travel');

/** The words people use when they ask about trails. */
export const TRAIL_ALIASES = ['hike', 'hikes', 'hiking', 'trail', 'trails', 'trailhead', 'walk'];
