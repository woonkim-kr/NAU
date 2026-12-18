import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatHandler } from '../src/server/chat-handler.ts';
import { openConversation } from '../src/server/conversation.ts';
import { applySituation, readContext, reconcileSituation, type Situation } from '../src/server/situation.ts';

const args = (field: keyof Situation, value: string, evidence: string) => ({ facts: [{ field, value, evidence }] });

test('unrelated evidence and unsupported meanings cannot store a fact', () => {
  assert.equal(applySituation({}, args('employment', 'unemployed', '안녕하세요'), '안녕하세요'), null);
  assert.equal(applySituation({}, args('employment', 'unemployed', '월세로 살아요'), '저는 월세로 살아요.'), null);
  assert.equal(applySituation({}, args('employment', 'unemployed', '취업 상태'), '저는 취업 상태입니다.'), null);
  assert.equal(applySituation({}, args('age', '20', '20세'), '저는 20세쯤이에요.'), null);
  assert.equal(applySituation({}, args('region', '서울특별시 중구', '중구'), '저는 중구에서 살아요.'), null);
});

test('negation, hypotheticals, quoted text, past facts and third-party statements are not self-confirmation', () => {
  for (const text of [
    '저는 무직이 아니에요.', '제가 무직이라면 어떻게 하나요?', '만약 제가 무직입니다. 라고 가정해요.',
    '제 동생은 무직입니다.', '저는 동생이 무직이라고 말했어요.', '“저는 무직입니다.”', '저는 무직인 것 같아요.',
    '예전에는 무직이었어요.', 'I am not unemployed.', 'My brother is unemployed.', 'If I am unemployed.', 'I am unemployed?',
    "I am unemployed. That's what my brother wrote.", 'I am unemployed. Maybe.',
  ]) {
    const evidence = /무직/.test(text) ? '무직' : 'unemployed';
    assert.equal(applySituation({}, args('employment', 'unemployed', evidence), text), null, text);
    assert.deepEqual(reconcileSituation({}, text), {}, text);
  }
});

test('explicit user declarations independently confirm exact values', () => {
  assert.deepEqual(applySituation({}, args('employment', 'unemployed', '무직'), '저는 현재 무직입니다.'), { employment: 'unemployed' });
  assert.deepEqual(reconcileSituation({}, '저는 만 20세입니다. 저는 월세로 살아요. 저희 가구는 2명입니다. 저는 서울특별시 종로구에서 살아요.'),
    { age: 20, housing: 'rent', householdSize: 2, region: '서울특별시 종로구' });
  assert.deepEqual(reconcileSituation({}, 'I am currently employed. I have no income. My household has 3 people.'),
    { employment: 'employed', income: 'none', householdSize: 3 });
});

test('explicit correction replaces prior facts and withdrawal removes only the indicated fact', () => {
  const current = { age: 20, income: 'stable', employment: 'unemployed' } as const;
  assert.deepEqual(reconcileSituation(current, '정정합니다. 저는 무직이 아니라 취업 상태입니다. 저는 21세입니다.'),
    { age: 21, income: 'stable', employment: 'employed' });
  assert.deepEqual(applySituation(current, args('income', 'unknown', '제 소득 정보를 철회합니다'), '제 소득 정보를 철회합니다.'),
    { age: 20, employment: 'unemployed' });
  assert.deepEqual(reconcileSituation(current, '저는 무직이 아닙니다.'), { age: 20, income: 'stable' });
  assert.deepEqual(reconcileSituation({}, '저는 무직입니다. 저는 무직이 아니에요.'), {});
  assert.equal(applySituation(current, args('income', 'unknown', '안녕하세요'), '안녕하세요'), null);
});

test('legacy context keeps non-profile state but discards unverified facts', () => {
  const restored = readContext({ situation: { employment: 'unemployed' }, nearby: 'station', policies: [] });
  assert.equal(restored.situation, undefined);
  assert.equal(restored.nearby, 'station');
  assert.deepEqual(restored.policies, []);
});

test('an invalid model fact does not reach the consultation token; corrections apply without a model tool', async () => {
  const key = 'fixture-model-secret';
  let calls = 0;
  let toolStatus: unknown;
  const handler = createChatHandler('fixture instructions', async (_url, options) => {
    const payload = JSON.parse(String(options?.body));
    if (++calls === 1) return Response.json({ status: 'completed', output: [{ type: 'function_call', name: 'record_situation',
      call_id: 'store_invalid', arguments: JSON.stringify(args('employment', 'unemployed', '안녕하세요')) }] });
    if (calls === 2) toolStatus = JSON.parse(payload.input.at(-1).output).status;
    return Response.json({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text',
      text: JSON.stringify({ text: '편하게 말씀해 주세요.' }) }] }] });
  });
  async function send(content: string, conversationToken?: string) {
    const response = await handler(new Request('http://localhost/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'message', content, conversationToken }) }), { OPENROUTER_API_KEY: key });
    assert.equal(response.status, 200);
    return (await response.json()).conversationToken as string;
  }
  let token = await send('안녕하세요');
  assert.equal(toolStatus, 'invalid_arguments');
  assert.deepEqual((await openConversation(token, key, Date.now()))?.context.situation, {});
  token = await send('저는 무직입니다.', token);
  assert.deepEqual((await openConversation(token, key, Date.now()))?.context.situation, { employment: 'unemployed' });
  token = await send('제 고용 정보를 삭제해 주세요.', token);
  assert.deepEqual((await openConversation(token, key, Date.now()))?.context.situation, {});
});
