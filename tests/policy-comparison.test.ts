import assert from 'node:assert/strict';
import test from 'node:test';
import type { PolicyRecommendation } from '../src/shared/support.ts';
import { createChatHandler } from '../src/server/chat-handler.ts';
import { sealConversation } from '../src/server/conversation.ts';
import { verifyPolicyConditions } from '../src/server/policy-comparison.ts';

type Conditions = PolicyRecommendation['conditions'];
const claim = (excerpt: string, assessment: Conditions[number]['assessment'] = 'matches', field: Conditions[number]['field'] = 'eligibility'): Conditions[number] =>
  ({ excerpt, field, assessment });

test('knowing only the age cannot confirm housing or income conditions', () => {
  const eligibility = '임차 가구';
  const selection = '소득이 없는 가구';
  assert.deepEqual(verifyPolicyConditions([claim(eligibility), claim(selection, 'does_not_match', 'selection')], { eligibility, selection }, { age: 20 }),
    [claim(eligibility, 'unknown'), claim(selection, 'unknown', 'selection')]);
});

test('supported criteria compare from confirmed numbers or facts rather than the model verdict', () => {
  const eligibility = '만 19세 이상';
  const selection = '신청자 본인 소득 없음';
  assert.deepEqual(verifyPolicyConditions([claim(eligibility, 'does_not_match'), claim(selection, 'matches', 'selection')],
    { eligibility, selection }, { age: 20, income: 'stable' }), [claim(eligibility), claim(selection, 'does_not_match', 'selection')]);
  assert.equal(verifyPolicyConditions([claim('만 20세 미만')], { eligibility: '만 20세 미만' }, { age: 20 })[0].assessment, 'does_not_match');
  assert.equal(verifyPolicyConditions([claim('2인 가구')], { eligibility: '2인 가구' }, { householdSize: 2 })[0].assessment, 'matches');
});

test('a compound condition needs every fact and cannot be decided by a matching excerpt alone', () => {
  const eligibility = '만 19세 이상 및 임차 가구';
  assert.deepEqual(verifyPolicyConditions([claim(eligibility), claim('만 19세 이상')], { eligibility }, { age: 20 }).slice(0, 2),
    [claim(eligibility, 'unknown'), claim('만 19세 이상', 'unknown')]);
  assert.equal(verifyPolicyConditions([claim(eligibility)], { eligibility }, { age: 20, housing: 'rent' })[0].assessment, 'matches');
  assert.equal(verifyPolicyConditions([claim(eligibility)], { eligibility }, { age: 20, housing: 'owned' })[0].assessment, 'does_not_match');
  assert.equal(verifyPolicyConditions([claim(eligibility)], { eligibility }, { age: 18 })[0].assessment, 'unknown');
});

test('ambiguous, comparative or unsupported clauses, fabricated quotes and missing policy evidence stay unknown', () => {
  for (const eligibility of ['기준 중위소득 60% 이하', '소득이 없는 가구', '임차 가구 또는 무주택 가구', '만 19세 이상(예외 있음)', '해당 지역에 2년 이상 거주', '만 19세 이상…']) {
    assert.equal(verifyPolicyConditions([claim(eligibility)], { eligibility }, { age: 20, housing: 'rent', income: 'none' })[0].assessment, 'unknown');
  }
  assert.deepEqual(verifyPolicyConditions([claim('만 19세 이상')], { eligibility: '만 25세 이상' }, { age: 20 })[0],
    { field: 'eligibility', assessment: 'unknown' });
  assert.equal(verifyPolicyConditions([claim('임차 가구')], {}, { housing: 'rent' })[0].assessment, 'unknown');
});

test('the chat handler returns server decisions and rejects fabricated recommendation IDs', async () => {
  const key = 'fixture-router-secret';
  const eligibility = '만 19세 이상';
  const selection = '만 19세 이상 및 임차 가구';
  const policy = { source: 'national' as const, id: 'N1', name: '공식 정책', eligibility, selection };
  const token = await sealConversation([], key, Date.now(), { policies: [policy], situation: { age: 20 } });
  const reason = '지원 대상의 세부 기준은 공식 정보에서 확인할 수 있어요.';
  const handler = createChatHandler('fixture instructions', async () => Response.json({ status: 'completed', output: [{ type: 'message',
    role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify({ text: '조건을 함께 살펴볼 수 있어요.', recommendations: [
      { policyRef: 'national:N1', reason, conditions: [claim(eligibility, 'does_not_match'), claim(selection, 'matches', 'selection')] },
      { policyRef: 'national:Fake', reason, conditions: [claim(eligibility)] },
    ] }) }] }] }), Date.now, async () => assert.fail('no external lookup is needed for authenticated policy evidence'));
  const response = await handler(new Request('http://localhost/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'message', content: '이 정책을 다시 비교해 주세요.', conversationToken: token }) }), { OPENROUTER_API_KEY: key });
  assert.equal(response.status, 200);
  const answer = await response.json();
  assert.deepEqual(answer.recommendations, [{ policyRef: 'national:N1', reason, conditions: [claim(eligibility), claim(selection, 'unknown', 'selection')] }]);
  assert.deepEqual(answer.welfare.policies, [policy]);
});
