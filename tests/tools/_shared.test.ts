import { describe, it, expect, vi, afterEach } from 'vitest';
import { textOf } from '@chrischall/mcp-utils/test';
import { AllTrailsClient } from '../../src/client.js';
import {
  jsonResponse,
  textResponse,
  resolveUserId,
  summarizeTrail,
  summarizeTrailDetail,
  summarizePhoto,
  summarizeSearchResult,
  summarizeFeedItem,
  summarizeListItem,
  summarizeLocation,
  summarizeProfile,
  summarizeUserList,
} from '../../src/tools/_shared.js';

afterEach(() => {
  delete process.env.ALLTRAILS_USER_ID;
  vi.restoreAllMocks();
});

function clientReturning(value: unknown) {
  const c = new AllTrailsClient();
  vi.spyOn(c, 'request').mockResolvedValue(value);
  return c;
}

describe('jsonResponse', () => {
  it('wraps a payload as a single text block with NO formatting whitespace', () => {
    const result = jsonResponse({ foo: 'bar', n: 1 });
    expect(result.content).toHaveLength(1);
    expect(result.content[0].type).toBe('text');
    expect(textOf(result)).toBe('{"foo":"bar","n":1}');
  });

  it('never touches whitespace inside a value — a review body is content', () => {
    const comment = 'Great hike.\n\n  Muddy after rain.   ';
    const text = textOf(jsonResponse({ comment }));
    expect(JSON.parse(text).comment).toBe(comment);
    expect(text.split('\n')).toHaveLength(1);
  });
});

describe('textResponse', () => {
  it('wraps a string with no JSON-encoding', () => {
    expect(textResponse('hello').content[0]).toEqual({ type: 'text', text: 'hello' });
  });
});

describe('resolveUserId', () => {
  it('returns an explicitly provided id without calling /me', async () => {
    const c = clientReturning({});
    expect(await resolveUserId(c, '999')).toBe('999');
    expect(c.request).not.toHaveBeenCalled();
  });

  it('falls back to ALLTRAILS_USER_ID when the arg is blank', async () => {
    process.env.ALLTRAILS_USER_ID = '555';
    const c = clientReturning({});
    expect(await resolveUserId(c, '   ')).toBe('555');
    expect(c.request).not.toHaveBeenCalled();
  });

  it('resolves via /api/alltrails/me when nothing is provided (user.id)', async () => {
    const c = clientReturning({ user: { id: 42, name: 'Chris' } });
    expect(await resolveUserId(c)).toBe('42');
    expect(c.request).toHaveBeenCalledWith('GET', '/api/alltrails/me');
  });

  it('falls back to a top-level id when user.id is absent', async () => {
    const c = clientReturning({ id: '77' });
    expect(await resolveUserId(c)).toBe('77');
  });

  it('resolves via the users[] envelope the live /me actually returns', async () => {
    // Captured 2026-07-02: GET /api/alltrails/me → { users: [{ id, ... }] }
    const c = clientReturning({ users: [{ id: 12345678, username: 'some-hiker' }] });
    expect(await resolveUserId(c)).toBe('12345678');
  });

  it('throws an actionable error when /me yields no id (not signed in)', async () => {
    const c = clientReturning({});
    await expect(resolveUserId(c)).rejects.toThrow(/Could not determine your AllTrails user id/);
  });

  it('throws when the users[] envelope is empty', async () => {
    const c = clientReturning({ users: [] });
    await expect(resolveUserId(c)).rejects.toThrow(/Could not determine your AllTrails user id/);
  });
});

describe('summarizeTrail', () => {
  it('projects the full documented field set', () => {
    expect(summarizeTrail({
      objectID: 10236086,
      name: 'Angels Landing',
      slug: 'us/utah/angels-landing-trail',
      length: 8047,
      elevation_gain: 452,
      difficulty_rating: 5,
      avg_rating: 4.8,
      num_reviews: 12000,
      area_name: 'Zion National Park',
      state_name: 'Utah',
      popularity: 0.99,
    })).toEqual({
      id: '10236086',
      name: 'Angels Landing',
      slug: 'us/utah/angels-landing-trail',
      lengthMeters: 8047,
      lengthMiles: 5,
      elevationGainMeters: 452,
      elevationGainFeet: 1483,
      difficulty: 5,
      rating: 4.8,
      numReviews: 12000,
      area: 'Zion National Park',
      region: 'Utah',
      popularity: 0.99,
    });
  });

  it('falls back across the id variants (objectID → ID → id)', () => {
    expect(summarizeTrail({ ID: 42 }).id).toBe('42');
    expect(summarizeTrail({ id: '7' }).id).toBe('7');
  });

  it('leaves id undefined when no id variant is present', () => {
    expect(summarizeTrail({ name: 'Nameless' }).id).toBeUndefined();
  });

  it('omits imperial conversions when the metric fields are absent', () => {
    const s = summarizeTrail({ name: 'Nameless' });
    expect(s.lengthMiles).toBeUndefined();
    expect(s.elevationGainFeet).toBeUndefined();
  });
});

describe('summarizeTrailDetail', () => {
  it('adds overview, route type, and location to the listing summary', () => {
    expect(summarizeTrailDetail({
      id: 7,
      name: 'Rim Trail',
      length: 1609.344,
      overview: 'A scenic rim walk.',
      routeType: { name: 'Out & back' },
      location: { latitude: 36.06, longitude: -112.14, city: 'Grand Canyon', region: 'Arizona', country: 'United States' },
    })).toEqual({
      id: '7',
      name: 'Rim Trail',
      lengthMeters: 1609.344,
      lengthMiles: 1,
      overview: 'A scenic rim walk.',
      routeType: 'Out & back',
      location: { latitude: 36.06, longitude: -112.14, city: 'Grand Canyon', region: 'Arizona', country: 'United States' },
    });
  });

  it('leaves detail fields undefined when absent', () => {
    const s = summarizeTrailDetail({ id: 1 });
    expect(s.overview).toBeUndefined();
    expect(s.routeType).toBeUndefined();
    expect(s.location).toBeUndefined();
  });

  it('drops a present-but-empty location object instead of emitting {}', () => {
    // A location object whose subfields are all absent must not serialize to {}.
    const s = summarizeTrailDetail({ id: 1, location: { city: undefined } });
    expect(s.location).toBeUndefined();
    expect(JSON.stringify(s)).not.toContain('location');
  });

  it('keeps location when at least one subfield is present', () => {
    const s = summarizeTrailDetail({ id: 1, location: { city: 'Moab' } });
    expect(s.location).toEqual({ city: 'Moab' });
  });
});

describe('summarizePhoto', () => {
  it('projects the captured photo shape, deriving a fetchable image url', () => {
    // Captured 2026-07-02: GET /api/alltrails/v2/trails/{id}/photos → { photos: [...] }
    expect(summarizePhoto({
      id: 49001265,
      title: 'Summit view',
      description: null,
      likeCount: 3,
      photoHash: '3bb1d835d02a8e22989c0c813a2794ce',
      trailId: 10236086,
      location: { postalCode: null, city: null, latitude: 63.7424617, longitude: -148.9533833 },
      user: { id: 23711569, firstName: 'Connie', lastName: 'Blade' },
      metadata: { created: '2022-07-02T21:07:21Z', status: 'A' },
    }, 'live-captured-key')).toEqual({
      id: '49001265',
      title: 'Summit view',
      likeCount: 3,
      user: 'Connie Blade',
      uploadedAt: '2022-07-02T21:07:21Z',
      latitude: 63.7424617,
      longitude: -148.9533833,
      url: 'https://www.alltrails.com/api/alltrails/photos/49001265/image?size=large&key=live-captured-key',
    });
  });

  it('omits the key param when no captured key is available yet', () => {
    const s = summarizePhoto({ id: 7 });
    expect(s.url).toBe('https://www.alltrails.com/api/alltrails/photos/7/image?size=large');
  });

  it('drops empty title, null description, and omits the url when the id is missing', () => {
    const s = summarizePhoto({ title: '', description: null });
    expect(s.title).toBeUndefined();
    expect(s.description).toBeUndefined();
    expect(s.url).toBeUndefined();
    expect(JSON.stringify(s)).toBe('{}');
  });

  it('keeps a non-empty description and a single-name user', () => {
    const s = summarizePhoto({ id: '5', description: 'Great falls', user: { firstName: 'Ana' } });
    expect(s.description).toBe('Great falls');
    expect(s.user).toBe('Ana');
  });

  it('url-encodes the photo id in the derived image url', () => {
    // Defensive: ids are numeric in practice, but every other path-param
    // interpolation in the repo encodes — keep the URL safe under drift.
    const s = summarizePhoto({ id: 'a/b?c' });
    expect(s.url).toContain('/api/alltrails/photos/a%2Fb%3Fc/image');
  });

  it('maps the explicit nulls the live payload carries to omitted fields', () => {
    const s = summarizePhoto({
      id: 9,
      likeCount: null,
      location: { latitude: null, longitude: null },
      user: { firstName: null, lastName: null },
      metadata: { created: null },
    });
    expect(s.likeCount).toBeUndefined();
    expect(s.latitude).toBeUndefined();
    expect(s.longitude).toBeUndefined();
    expect(s.user).toBeUndefined();
    expect(s.uploadedAt).toBeUndefined();
  });
});

describe('summarizeSearchResult', () => {
  it('prefers the numeric ID over the prefixed objectID and projects search extras', () => {
    // Captured 2026-07-02: POST /api/alltrails/explore/v1/search → searchResults[]
    expect(summarizeSearchResult({
      ID: 10376954,
      objectID: 'trail-10376954',
      type: 'trail',
      name: 'Los Angeles Historic Park',
      slug: 'trail/us/california/los-angeles-historic-park',
      length: 1770.274,
      elevation_gain: 4.8768,
      difficulty_rating: '1',
      avg_rating: 4.6,
      num_reviews: 591,
      area_name: 'Los Angeles State Historic Park',
      state_name: 'California',
      city_name: 'Dodgertown',
      country_name: 'United States',
      duration_minutes: 20,
      is_closed: false,
      popularity: 93.8056,
    })).toEqual({
      id: '10376954',
      type: 'trail',
      name: 'Los Angeles Historic Park',
      slug: 'trail/us/california/los-angeles-historic-park',
      lengthMeters: 1770.274,
      lengthMiles: 1.1,
      elevationGainMeters: 4.8768,
      elevationGainFeet: 16,
      difficulty: '1',
      rating: 4.6,
      numReviews: 591,
      area: 'Los Angeles State Historic Park',
      region: 'California',
      city: 'Dodgertown',
      country: 'United States',
      durationMinutes: 20,
      closed: false,
      popularity: 93.8056,
    });
  });

  it('falls back to objectID when no numeric id variant is present', () => {
    expect(summarizeSearchResult({ objectID: 'trail-42' }).id).toBe('trail-42');
  });

  it('maps null search extras (and a missing id) to omitted fields', () => {
    const s = summarizeSearchResult({
      type: null,
      city_name: null,
      country_name: null,
      duration_minutes: null,
      is_closed: null,
    });
    expect(s.id).toBeUndefined();
    expect(s.type).toBeUndefined();
    expect(s.city).toBeUndefined();
    expect(s.country).toBeUndefined();
    expect(s.durationMinutes).toBeUndefined();
    expect(s.closed).toBeUndefined();
  });
});

describe('summarizeFeedItem', () => {
  // Captured 2026-07-02: GET .../feeds/{local|timeline|personal} →
  // { sections: [{ section_type: 'feed-item', itemData: {...} }], pageInfo }
  const capturedItemData = {
    itemID: '11265880-70a0-11f1-8080-8000276183d4',
    itemType: 'activity:created',
    timestamp: '2026-06-25T13:38:58.000Z',
    description:
      'Hiked <a data-id="10305376" rel="alltrails:trail" href="/trail/us/arizona/north-mountain-national-trail--4">North Mountain National Trail</a>',
    user: { id: 112285977, firstName: 'Jade', lastName: 'Sandoval', slug: 'jade-sandoval-4' },
    trail: { id: 10305376, name: 'North Mountain National Trail', slug: 'us/arizona/north-mountain-national-trail--4' },
    activity: {
      id: 394302462,
      name: 'Morning hike at North Mountain National Trail',
      rating: 4,
      activity: { uid: 'hiking', name: 'Hiking' },
      summaryStats: {
        calories: 299,
        distanceTotal: 2485.81,
        duration: 34,
        elevationGain: 172,
        elevationLoss: 167,
        timeMoving: 2066,
        timeTotal: 2066,
      },
    },
    review: { id: 71319107, rating: 4, comment: '' },
  };

  it('projects the captured activity feed item, stripping html from the description', () => {
    expect(summarizeFeedItem(capturedItemData)).toEqual({
      type: 'activity:created',
      timestamp: '2026-06-25T13:38:58.000Z',
      description: 'Hiked North Mountain National Trail',
      user: 'Jade Sandoval',
      trail: { id: '10305376', name: 'North Mountain National Trail', slug: 'us/arizona/north-mountain-national-trail--4' },
      activity: {
        type: 'Hiking',
        name: 'Morning hike at North Mountain National Trail',
        rating: 4,
        distanceMeters: 2485.81,
        distanceMiles: 1.54,
        durationMinutes: 34,
        elevationGainMeters: 172,
        elevationGainFeet: 564,
      },
      review: { rating: 4 },
    });
  });

  it('strips a hostile `<` flood in linear time (fleet-audit#1207)', () => {
    // A tag opener with no closer used to restart a `[^>]*` scan per `<`
    // (O(n²): 200 KB took ~15 s). The linear scan finishes in milliseconds.
    const flood = '<'.repeat(400_000);
    const started = performance.now();
    summarizeFeedItem({ itemType: 'activity:created', description: flood });
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('decodes html entities left behind after stripping tags', () => {
    const s = summarizeFeedItem({
      itemType: 'activity:created',
      description: 'Hiked <a href="/trail/x">Bob &amp; Alice&#39;s &quot;Loop&quot; &lt;Trail&gt;&nbsp;#2</a>',
    });
    expect(s.description).toBe('Hiked Bob & Alice\'s "Loop" <Trail> #2');
  });

  it('decodes numeric hex entities and apos, and does not double-decode &amp;lt;', () => {
    const s = summarizeFeedItem({
      itemType: 'activity:created',
      description: 'It&#x2019;s O&apos;Malley&#x27;s — literally &amp;lt; that',
    });
    expect(s.description).toBe("It’s O'Malley's — literally &lt; that");
  });

  it('drops empty nested objects instead of emitting {}', () => {
    const s = summarizeFeedItem({ itemType: 'user:connected' });
    expect(s).toEqual({ type: 'user:connected' });
    expect(JSON.stringify(s)).toBe('{"type":"user:connected"}');
  });

  it('maps the explicit nulls the live payload carries to omitted fields', () => {
    const s = summarizeFeedItem({
      itemType: null,
      timestamp: null,
      description: null,
      user: { firstName: null, lastName: null },
      trail: { name: null, slug: null },
      activity: {
        name: null,
        rating: null,
        activity: { name: null },
        summaryStats: { distanceTotal: null, duration: null, elevationGain: null },
      },
      review: { rating: null, comment: null },
    });
    expect(s).toEqual({});
    expect(JSON.stringify(s)).toBe('{}');
  });

  it('keeps a review comment when present and tolerates a stats-less activity', () => {
    const s = summarizeFeedItem({
      itemType: 'review:created',
      review: { rating: 5, comment: 'Lovely loop.' },
      activity: { name: 'Afternoon walk' },
    });
    expect(s.review).toEqual({ rating: 5, comment: 'Lovely loop.' });
    expect(s.activity).toEqual({ name: 'Afternoon walk' });
  });
});

describe('summarizeListItem', () => {
  it('projects the captured list-item shape (a sparse trail reference)', () => {
    // Captured 2026-07-08: GET /api/alltrails/lists/{id}/items →
    // { listItems: [{ id, listId, type, order, notes, trailId, metadata }] }.
    // Items carry NO trail details — only a trailId to hydrate via get_trail.
    expect(summarizeListItem({
      id: 665396,
      listId: 13572468,
      type: 'trail',
      order: 1,
      notes: 'Great in fall',
      trailId: 10264089,
      metadata: { status: 'A', created: '2017-08-11T16:50:35Z', updated: '2022-04-29T19:56:02Z' },
    })).toEqual({
      trailId: '10264089',
      type: 'trail',
      order: 1,
      notes: 'Great in fall',
      addedAt: '2017-08-11T16:50:35Z',
    });
  });

  it('omits null notes and a missing metadata block', () => {
    const s = summarizeListItem({ trailId: 42, type: 'trail', order: 2, notes: null });
    expect(s).toEqual({ trailId: '42', type: 'trail', order: 2 });
    expect(JSON.stringify(s)).not.toContain('notes');
    expect(JSON.stringify(s)).not.toContain('addedAt');
  });

  it('leaves trailId undefined when absent', () => {
    expect(summarizeListItem({ type: 'map', order: 1 }).trailId).toBeUndefined();
  });

  it('maps null type and order to omitted fields', () => {
    const s = summarizeListItem({ trailId: 7, type: null, order: null, notes: null });
    expect(s).toEqual({ trailId: '7' });
  });
});

describe('summarizeLocation', () => {
  it('projects a captured place record, preferring location_type as the kind', () => {
    // Captured 2026-07-08: POST /explore/v1/suggestions place record.
    expect(summarizeLocation({
      type: 'place',
      location_type: 'city',
      ID: 6641,
      objectID: 'cityo-6641',
      slug: 'us/oregon/portland',
      name: 'Portland',
      state_name: 'Oregon',
      country_name: 'United States',
      _geoloc: { lat: 45.5202, lng: -122.6742 },
      location_label: 'Oregon, United States',
    })).toEqual({
      name: 'Portland',
      kind: 'city',
      id: '6641',
      objectID: 'cityo-6641',
      slug: 'us/oregon/portland',
      latitude: 45.5202,
      longitude: -122.6742,
      region: 'Oregon',
      country: 'United States',
      label: 'Oregon, United States',
    });
  });

  it('projects an area record (parks slug, area kind)', () => {
    const s = summarizeLocation({
      type: 'area',
      location_type: 'area',
      ID: 10148763,
      objectID: 'area-10148763',
      slug: 'parks/us/oregon/portland-heights-park',
      name: 'Portland Heights Park',
      _geoloc: { lat: 45.5042073, lng: -122.7080829 },
      country_name: 'United States',
      location_label: 'Oregon, United States',
    });
    expect(s.kind).toBe('area');
    expect(s.slug).toBe('parks/us/oregon/portland-heights-park');
    expect(s.region).toBeUndefined();
  });

  it('falls back to type when location_type is absent, and omits a missing geoloc', () => {
    const s = summarizeLocation({ type: 'poi', ID: 5, name: 'X' });
    expect(s.kind).toBe('poi');
    expect(s.latitude).toBeUndefined();
    expect(s.longitude).toBeUndefined();
    expect(JSON.stringify(s)).toBe('{"name":"X","kind":"poi","id":"5"}');
  });

  it('projects an empty record to an empty object (all fields absent)', () => {
    const s = summarizeLocation({});
    expect(s.id).toBeUndefined();
    expect(s.name).toBeUndefined();
    expect(s.kind).toBeUndefined();
    expect(JSON.stringify(s)).toBe('{}');
  });
});

describe('resolveUserId id validation', () => {
  it('rejects a non-numeric ALLTRAILS_USER_ID before any request', async () => {
    process.env.ALLTRAILS_USER_ID = '..';
    const c = clientReturning({});
    await expect(resolveUserId(c)).rejects.toThrow(/ALLTRAILS_USER_ID must be a numeric AllTrails user id/);
    expect(c.request).not.toHaveBeenCalled();
  });

  it('rejects a non-numeric explicit userId', async () => {
    const c = clientReturning({});
    await expect(resolveUserId(c, '../x')).rejects.toThrow(/userId must be a numeric AllTrails user id/);
    expect(c.request).not.toHaveBeenCalled();
  });

  it('rejects a non-numeric id returned by /me', async () => {
    const c = clientReturning({ users: [{ id: '..' }] });
    await expect(resolveUserId(c)).rejects.toThrow(/non-numeric user id/);
  });
});

describe('per-user projections tolerate sparse records', () => {
  it('summarizeProfile drops null/missing fields', () => {
    expect(summarizeProfile({})).toEqual({});
    expect(
      summarizeProfile({ id: 'x', username: null, slug: null, firstName: null, lastName: null, location: null, isPro: null }),
    ).toEqual({ id: 'x' });
    expect(summarizeProfile({ location: { city: null, region: 'NC', country: null } })).toEqual({
      location: { region: 'NC' },
    });
    expect(summarizeProfile({ location: { city: 'Boone', region: null, country: 'US' } })).toEqual({
      location: { city: 'Boone', country: 'US' },
    });
  });

  it('summarizeUserList drops null/missing fields and prefers listItemsCount', () => {
    expect(summarizeUserList({})).toEqual({});
    expect(summarizeUserList({ id: 3, name: null, listItemsCount: null, itemCount: null, visibility: null })).toEqual({ id: '3' });
    expect(summarizeUserList({ listItemsCount: 1, itemCount: 9 })).toEqual({ itemCount: 1 });
  });
});
