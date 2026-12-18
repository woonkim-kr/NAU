import assert from 'node:assert/strict';
import test from 'node:test';
import { ChatRequestError } from '../src/client/chat-api.ts';
import { createChatSession } from '../src/client/chat-session.ts';
import type { ChatAnswer, ChatRequest } from '../src/shared/chat.ts';

function setup() {
  const calls: { payload: ChatRequest; signal: AbortSignal; resolve: (answer: ChatAnswer) => void; reject: (error: Error) => void }[] = [];
  const session = createChatSession((payload, signal) => new Promise((resolve, reject) => {
    calls.push({ payload, signal, resolve, reject });
  }));
  return { calls, session };
}

test('sends one opening, queues an early message, and keeps the actual opening in order', async () => {
  const { calls, session } = setup();
  session.start();
  session.start();
  assert.equal(session.getSnapshot().started, false);
  assert.deepEqual(calls.map(({ payload }) => payload), [{ kind: 'start' }]);
  assert.equal(session.send('English please.'), true);
  assert.equal(session.getSnapshot().started, true);
  assert.equal(session.send('second message'), false);
  assert.deepEqual(session.getSnapshot().messages, []);

  calls[0].resolve({ text: '안녕하세요. 무엇이 힘드신가요?', conversationToken: 'opening' });
  await Promise.resolve();
  assert.deepEqual(calls[1].payload, { kind: 'message', content: 'English please.', conversationToken: 'opening' });
  assert.equal(session.getSnapshot().openingFallback, false);
  calls[1].resolve({ text: 'Of course. What has been difficult lately?', conversationToken: 'continued' });
  await Promise.resolve();
  assert.equal(session.getSnapshot().messages.at(-1)?.content, 'Of course. What has been difficult lately?');
});

test('a queued message still goes through if opening fails', async () => {
  const { calls, session } = setup();
  session.start();
  session.send('첫 메시지');
  calls[0].reject(new ChatRequestError('unavailable'));
  await Promise.resolve();
  assert.deepEqual(calls[1].payload, { kind: 'message', content: '첫 메시지' });
  assert.equal(session.getSnapshot().openingFallback, true);
  assert.deepEqual(session.getSnapshot().messages, [{ role: 'user', content: '첫 메시지' }]);
  calls[1].resolve({ text: '첫 답변', conversationToken: 'continued' });
  await Promise.resolve();
  assert.equal(session.getSnapshot().openingFallback, true);
});

test('opening error allows both a retry and a direct user message', async () => {
  const { calls, session } = setup();
  session.start();
  calls[0].reject(new ChatRequestError('unavailable'));
  await Promise.resolve();
  assert.deepEqual(session.getSnapshot().failure, { kind: 'start', code: 'unavailable' });
  assert.equal(session.getSnapshot().openingFallback, true);

  session.retry();
  assert.deepEqual(calls[1].payload, { kind: 'start' });
  calls[1].reject(new Error('connection failure'));
  await Promise.resolve();
  assert.equal(session.send('상담 부탁드려요.'), true);
  assert.deepEqual(calls[2].payload, { kind: 'message', content: '상담 부탁드려요.' });
});

test('retries a failed user turn without duplicating it, or removes it when editing', async () => {
  const { calls, session } = setup();
  session.send('처음 질문');
  calls[0].reject(new ChatRequestError('empty_response'));
  await Promise.resolve();
  session.retry();
  assert.deepEqual(calls[1].payload, calls[0].payload);
  assert.equal(session.getSnapshot().messages.length, 1);
  calls[1].reject(new ChatRequestError('refused'));
  await Promise.resolve();
  assert.equal(session.editFailedMessage(), '처음 질문');
  assert.equal(session.getSnapshot().messages.length, 0);
  assert.equal(session.getSnapshot().failure, null);
  assert.equal(session.getSnapshot().started, true);
});

test('a reset aborts the previous request and discards a late answer and queued input', async () => {
  const { calls, session } = setup();
  session.start();
  session.send('discard this');
  session.reset();
  assert.equal(session.getSnapshot().started, false);
  assert.equal(session.getSnapshot().openingFallback, false);
  assert.equal(calls[0].signal.aborted, true);
  assert.deepEqual(calls[1].payload, { kind: 'start' });
  calls[0].resolve({ text: 'stale answer', conversationToken: 'stale' });
  calls[1].resolve({ text: '새 상담 첫 질문', conversationToken: 'fresh' });
  await Promise.resolve();
  assert.equal(calls.length, 2);
  assert.deepEqual(session.getSnapshot().messages, [{ role: 'assistant', content: '새 상담 첫 질문' }]);
  session.send('새 메시지');
  assert.deepEqual(calls[2].payload, { kind: 'message', content: '새 메시지', conversationToken: 'fresh' });
});

test('quick exit clears the conversation, approved results and token without starting another request', async () => {
  const { calls, session } = setup();
  session.start();
  const welfare = { status: 'ok' as const, policies: [], facilities: [
    { source: 'police' as const, name: '테스트 파출소', address: '서울특별시 종로구 테스트로 1' },
  ] };
  calls[0].resolve({ text: '조회 결과를 확인해 주세요.', conversationToken: 'old', welfare });
  await Promise.resolve();
  assert.deepEqual(session.getSnapshot().messages[0].welfare, welfare);
  session.send('다음 질문');
  assert.equal(calls[1].payload.kind === 'message' && calls[1].payload.conversationToken, 'old');
  session.clear();
  assert.equal(calls[1].signal.aborted, true);
  assert.deepEqual(session.getSnapshot(), { messages: [], phase: 'ready', queued: null, failure: null, started: false, openingFallback: false });
  assert.equal(calls.length, 2);
  calls[1].resolve({ text: '늦은 응답', conversationToken: 'stale' });
  await Promise.resolve();
  assert.equal(session.getSnapshot().messages.length, 0);
  assert.equal(session.send('재시작'), true);
  assert.deepEqual(calls[2].payload, { kind: 'message', content: '재시작' });
});

test('a successful opening retry replaces the fallback without adding it to the transcript', async () => {
  const { calls, session } = setup();
  session.start();
  calls[0].reject(new Error('opening failure'));
  await Promise.resolve();
  session.retry();
  assert.equal(session.getSnapshot().openingFallback, true);
  calls[1].resolve({ text: '다시 시도한 첫 질문', conversationToken: 'opening' });
  await Promise.resolve();
  assert.equal(session.getSnapshot().openingFallback, false);
  assert.deepEqual(session.getSnapshot().messages, [{ role: 'assistant', content: '다시 시도한 첫 질문' }]);
});
