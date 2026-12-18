import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatSession } from '../src/client/chat-session.ts';
import { findLocations, type Maps } from '../src/client/kakao-map.ts';
import { nearbyRegions, rankNearby, straightLineKm } from '../src/client/nearby-search.ts';
import { validateAnswer } from '../src/server/answer-schema.ts';
import { createChatHandler } from '../src/server/chat-handler.ts';
import { lookupNearby, parseNearbyRequest } from '../src/server/welfare.ts';
import type { WelfareFacility } from '../src/shared/welfare.ts';

const signal = new AbortController().signal;
const district = { province: '서울특별시', district: '중구' };
const env = { OPENROUTER_API_KEY: 'fake-router-key', PUBLIC_DATA_API_KEY: 'fake-data-key' };

function request(path: string, payload: unknown) {
  return new Request(`http://localhost:5173${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
}

const structuredAnswer = { text: 'What is most difficult right now?', options: ['Rent', 'Food'],
  writeLabel: 'I’ll explain myself', skipLabel: 'I’d rather not answer' };

test('choice responses allow short translated labels only, and unsafe options cannot reach the UI', () => {
  assert.deepEqual(validateAnswer(JSON.stringify(structuredAnswer)), { text: structuredAnswer.text,
    choices: { options: ['Rent', 'Food'], writeLabel: structuredAnswer.writeLabel, skipLabel: structuredAnswer.skipLabel } });
  for (const options of [['Food', '<script>'], ['Food', 'https://example.test'], [1, 2], Array(6).fill('answer'), ['Food', 'a'.repeat(91)]]) {
    assert.equal(validateAnswer(JSON.stringify({ ...structuredAnswer, options })), null);
  }
  assert.deepEqual(validateAnswer(JSON.stringify({ ...structuredAnswer, options: ['Food', ' food '] })), { text: structuredAnswer.text });
  assert.deepEqual(validateAnswer(JSON.stringify({ text: '일반 상담 답변', options: [], writeLabel: null, skipLabel: null })), { text: '일반 상담 답변' });
});

test('a choice sends just an ordinary user turn, and a second click on the same card is rejected', async () => {
  const submitted: unknown[] = [];
  const choices = { options: ['Rent', 'Food'], skipLabel: 'Not now' };
  const session = createChatSession(async (payload) => {
    submitted.push(payload);
    return { text: 'What do you need?', conversationToken: 'session-token', choices };
  });
  session.start();
  await Promise.resolve();
  const first = session.getSnapshot().messages[0];
  assert.equal(session.choose(first, 'not a choice'), false);
  assert.equal(session.choose(first, 'Rent'), true);
  assert.equal(session.choose(first, 'Food'), false);
  assert.deepEqual(submitted[1], { kind: 'message', content: 'Rent', conversationToken: 'session-token' });
  await Promise.resolve();
  assert.equal(session.choose(first, 'Rent'), false);
  const second = session.getSnapshot().messages.at(-1)!;
  assert.equal(session.choose(second, null), true);
  assert.deepEqual(submitted[2], { kind: 'message', content: 'Not now', conversationToken: 'session-token' });
});

test('a model tool can offer a location card without performing any public-data lookup', async () => {
  let rounds = 0;
  const handler = createChatHandler('private instructions', async (_url, init) => {
    const sent = JSON.parse(String(init?.body));
    if (++rounds === 1) return Response.json({ status: 'completed', output: [{ type: 'function_call', name: 'offer_nearby_search',
      call_id: 'call_nearby', arguments: '{"subject":"police"}' }] });
    assert.deepEqual(JSON.parse(sent.input.at(-1).output), { status: 'location_picker_available' });
    return Response.json({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text',
      text: JSON.stringify({ ...structuredAnswer, text: 'Choose a search location if you would like.' }) }] }] });
  }, Date.now, async () => assert.fail('external data must wait for the user'));
  const response = await handler(request('/api/chat', { kind: 'message', content: 'Find a public police station near this landmark.' }), env);
  assert.equal(response.status, 200);
  const answer = await response.json();
  assert.equal(answer.nearby, 'station');
  assert.equal(answer.choices, undefined);
  assert.equal(answer.welfare, undefined);
  assert.equal(rounds, 2);
});

test('nearby endpoint rejects precise locations, duplicate regions, protected categories and non-regional fields', async () => {
  let external = 0;
  const handler = createChatHandler('private instructions', async () => assert.fail('never send location to OpenRouter'), Date.now,
    async (input) => {
      external += 1;
      const url = new URL(String(input));
      assert.equal(url.host, 'api.odcloud.kr');
      assert.deepEqual([...url.searchParams.keys()].sort(), ['cond[주소::LIKE]', 'page', 'perPage', 'returnType', 'serviceKey'].sort());
      return Response.json({ data: [] });
    });
  const safe = { subject: 'police', regions: [district] };
  for (const payload of [
    { ...safe, lat: 37.5, lng: 127 }, { ...safe, content: 'private address' },
    { ...safe, regions: [{ ...district, gps: 'private coordinates' }] },
    { ...safe, regions: [{ ...district, district: '중구 상세로 123' }] },
    { ...safe, regions: [district, district] }, { ...safe, subject: 'shelter' },
  ]) assert.equal((await handler(request('/api/nearby', payload), env)).status, 400);
  assert.equal(external, 0);
  const response = await handler(request('/api/nearby', safe), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, 'empty');
  assert.ok(external > 0);
});

test('gathers more than three candidates and includes additional pages and requested adjacent districts', async () => {
  const selection = parseNearbyRequest({ subject: 'police', regions: [district, { ...district, district: '종로구' }] })!;
  const found = await lookupNearby(selection, env.PUBLIC_DATA_API_KEY, signal, async (input) => {
    const url = new URL(String(input));
    const area = url.searchParams.get('cond[주소::LIKE]')!;
    if (!area.startsWith('서울특별시')) return Response.json({ data: [] });
    const secondPage = url.searchParams.get('page') === '2';
    const matchCount = area.endsWith('중구') ? 53 : 4;
    const length = secondPage ? 3 : Math.min(50, matchCount);
    const data = Array.from({ length }, (_, index) => ({ 관서명: `${index}번`, 구분: '파출소', 주소: `${area} 공개로 ${index + (secondPage ? 51 : 1)}` }));
    return Response.json({ matchCount, data });
  });
  assert.equal(found.status, 'ok');
  assert.equal(found.facilities.length, 57);
  assert.ok(found.facilities.some((facility) => facility.address.endsWith('공개로 53')));
  assert.ok(found.facilities.some((facility) => facility.address.includes('종로구')));
});

test('Kakao results retain location choices; reverse probes include adjacent districts, and candidates are ranked by distance', async () => {
  const origin = { lat: 37.559, lng: 127.001 };
  const lookups: string[] = [];
  const maps = { services: { Status: { OK: 'OK' }, Geocoder: class {
    addressSearch(address: string, receive: (results: { x: string; y: string; address_name: string }[], status: string) => void) {
      lookups.push(address);
      receive(address === 'unknown' ? [] : [{ x: '127.002', y: '37.559', address_name: '서울 중구 테스트로 1' }], 'OK');
    }
    coord2RegionCode(lng: number, lat: number, receive: (results: object[], status: string) => void) {
      receive([{ region_type: 'H', region_1depth_name: '서울', region_2depth_name: lat > origin.lat + 0.01 ? '종로구' : '중구' }], 'OK');
      assert.ok(Math.abs(lng - origin.lng) < 0.04);
    }
  }, Places: class {
    keywordSearch(keyword: string, receive: (results: object[], status: string) => void) {
      receive(['서울', '다른'].map((where) => ({ x: '127.001', y: '37.559', place_name: `${keyword} ${where}캠퍼스`, address_name: where })), 'OK');
    }
  } } } as unknown as Maps;
  assert.equal((await findLocations(maps, 'place', '동국대학교')).length, 2);
  assert.equal((await findLocations(maps, 'address', '서울 중구 테스트로 1')).length, 1);
  assert.deepEqual((await nearbyRegions(maps, origin, signal)).map((region) => region.district), ['중구', '종로구']);
  const stations: WelfareFacility[] = [
    { source: 'police', name: 'Far', address: 'far', coordinates: { lat: origin.lat + 0.1, lng: origin.lng } },
    { source: 'police', name: 'Unknown', address: 'unknown' },
    { source: 'police', name: 'Near', address: 'near' },
  ];
  const ranked = await rankNearby(maps, origin, stations, signal);
  assert.deepEqual(ranked.map(({ name }) => name), ['Near', 'Far', 'Unknown']);
  assert.ok(straightLineKm(origin, stations[0].coordinates!) > 11);
  assert.equal(lookups.includes('far'), false);
});
