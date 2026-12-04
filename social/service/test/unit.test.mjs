import test from 'node:test';
import assert from 'node:assert/strict';
import { zonedToUtc, utcToZoned, mondayOf, jitterMinutes } from '../src/time.mjs';
import { xLength, validate } from '../src/posts.mjs';
import { toCommentary } from '../src/publishers/linkedin.mjs';
import { oauthHeader } from '../src/publishers/x.mjs';
import { slotsFor } from '../src/drafter.mjs';

test('Istanbul times convert to UTC and back', () => {
  const d = zonedToUtc('2026-12-07', '09:30', 'Europe/Istanbul');
  assert.equal(d.toISOString(), '2026-12-07T06:30:00.000Z');
  assert.deepEqual(utcToZoned(d, 'Europe/Istanbul'), { day: '2026-12-07', time: '09:30', weekday: 1 });
  assert.equal(mondayOf('2026-12-13'), '2026-12-07');
  for (const id of ['a', 'x-1', 'ig-2026-12-07-1000']) assert.ok(Math.abs(jitterMinutes(id, 10)) <= 10);
});

test('X length counts URLs as 23', () => {
  assert.equal(xLength('hi https://www.techadastra.com/en/programs/very/long/path'), 3 + 23);
  assert.ok(validate({ platform: 'x', day: '2026-12-07', time: '09:10', text: 'a'.repeat(281) }).length);
  assert.deepEqual(validate({ platform: 'x', day: '2026-12-07', time: '09:10', text: 'a'.repeat(280) }), []);
  assert.ok(validate({ platform: 'instagram', day: '2026-12-07', time: '09:10', text: 'caption' }).some((e) => e.includes('card')));
});

test('LinkedIn commentary escapes reserved characters and keeps hashtags', () => {
  assert.equal(toCommentary('Hi (team) #AI'), 'Hi \\(team\\) {hashtag|\\#|AI}');
});

test('X OAuth signature matches the documented example', () => {
  const h = oauthHeader('POST', 'https://api.twitter.com/1.1/statuses/update.json?include_entities=true&status=Hello%20Ladies%20%2B%20Gentlemen%2C%20a%20signed%20OAuth%20request%21',
    { apiKey: 'xvz1evFS4wEEPTGEFPHBog', apiSecret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw', accessToken: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb', accessSecret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE' },
    { nonce: 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg', timestamp: '1318622958' });
  assert.ok(h.includes('oauth_signature="hCtSmYh%2BiHYCEqBWrE7C7hYmtUk%3D"'));
});

test('weekly slots follow settings: 7 LinkedIn, 21 X, 21 Instagram', () => {
  const settings = { platforms: { linkedin: { weekday: ['09:30'], weekend: ['11:00'] }, x: { weekday: ['a', 'b', 'c'].map((_, i) => `0${i + 7}:00`), weekend: ['10:00', '14:00', '19:00'] }, instagram: { weekday: ['10:00', '14:30', '20:00'], weekend: ['11:00', '15:00', '20:00'] } } };
  const s = slotsFor('2026-12-14', settings);
  const count = (p) => s.filter((x) => x.platform === p).length;
  assert.deepEqual([count('linkedin'), count('x'), count('instagram')], [7, 21, 21]);
  assert.equal(new Set(s.map((x) => x.id)).size, 49);
});
