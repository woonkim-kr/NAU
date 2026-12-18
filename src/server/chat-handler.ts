import {
  isRecord,
  MAX_USER_CHARS,
  type ChatErrorCode,
  type ChatRequest,
  type Message,
} from '../shared/chat.ts';
import { MAX_TOKEN_CHARS, openConversation, recentMessages, sealConversation } from './conversation.ts';
import { askOpenRouter, type OpenRouterEnv } from './openrouter.ts';
import { lookupNearby, parseNearbyRequest } from './welfare.ts';
import { isPoliceSubject } from '../shared/welfare.ts';
import type { ConsultationContext } from './situation.ts';
import { searchPoliceReferences } from './web-search.ts';

const MAX_BODY_BYTES = 224 * 1024;
const REQUESTS_PER_MINUTE = 30;
const WINDOW_MS = 60_000;

const errorStatus: Record<ChatErrorCode, number> = {
  invalid_request: 400,
  invalid_session: 409,
  too_large: 413,
  rate_limited: 429,
  unavailable: 503,
  connection: 502,
  timeout: 504,
  refused: 422,
  empty_response: 502,
};

function json(data: object, status = 200, headers?: Record<string, string>) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

function errorResponse(error: ChatErrorCode) {
  return json({ error }, errorStatus[error]);
}

async function readBody(request: Request, maxBytes: number): Promise<unknown> {
  if (Number(request.headers.get('content-length')) > maxBytes) throw new RangeError();

  const reader = request.body?.getReader();
  if (!reader) throw new SyntaxError();

  const decoder = new TextDecoder('utf-8', { fatal: true });
  let body = '';
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) throw new RangeError();
      body += decoder.decode(value, { stream: true });
    }
    return JSON.parse(body + decoder.decode()) as unknown;
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function parsePayload(body: unknown): ChatRequest | ChatErrorCode {
  if (!isRecord(body)) return 'invalid_request';
  if (body.kind === 'start' && Object.keys(body).length === 1) return { kind: 'start' };
  if (body.kind !== 'message' || typeof body.content !== 'string' || !body.content.trim() ||
      Object.keys(body).some((key) => !['kind', 'content', 'conversationToken'].includes(key)) ||
      (Object.hasOwn(body, 'conversationToken') && typeof body.conversationToken !== 'string')) {
    return 'invalid_request';
  }
  const token = typeof body.conversationToken === 'string' ? body.conversationToken : undefined;
  if (body.content.length > MAX_USER_CHARS || (token && token.length > MAX_TOKEN_CHARS)) return 'too_large';
  return { kind: 'message', content: body.content, conversationToken: token };
}

export function createChatHandler(instructions: string | null, fetchResponse?: typeof fetch, now = Date.now, fetchData?: typeof fetch) {
  const privateLines = instructions?.split('\n').map((line) => line.replace(/^\s*(?:- |\d+\. )?/, '').trim())
    .filter((line) => line.length >= 100 && !line.startsWith('NA:U:')) ?? [];
  let windowEnds = 0;
  let requests = 0;

  return async (request: Request, env: OpenRouterEnv): Promise<Response> => {
    const path = new URL(request.url).pathname;
    if (path !== '/api/chat' && path !== '/api/nearby') return json({ error: 'invalid_request' }, 404);
    if (request.method !== 'POST') return json({ error: 'invalid_request' }, 405, { Allow: 'POST' });

    const origin = request.headers.get('origin');
    if (origin !== null && origin !== new URL(request.url).origin) return json({ error: 'invalid_request' }, 403);
    if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      return json({ error: 'invalid_request' }, 415);
    }

    let body: unknown;
    try {
      body = await readBody(request, path === '/api/nearby' ? 2048 : MAX_BODY_BYTES);
    } catch (error) {
      return errorResponse(error instanceof RangeError ? 'too_large' : 'invalid_request');
    }
    const key = env.OPENROUTER_API_KEY?.trim();
    const publicKey = env.PUBLIC_DATA_API_KEY?.trim();
    const tavilyKey = env.TAVILY_API_KEY?.trim();
    let decodedPublicKey: string | undefined;
    try { decodedPublicKey = publicKey && decodeURIComponent(publicKey); } catch { /* use the configured value */ }
    const secrets = [key, publicKey, decodedPublicKey, tavilyKey].filter((value): value is string => Boolean(value));
    const nearby = path === '/api/nearby' ? parseNearbyRequest(body) : null;
    if (path === '/api/nearby' && !nearby) return errorResponse('invalid_request');
    const payload = nearby ? null : parsePayload(body);
    if (typeof payload === 'string') return errorResponse(payload);

    const timestamp = now();
    if (timestamp >= windowEnds) {
      windowEnds = timestamp + WINDOW_MS;
      requests = 0;
    }
    if (requests >= REQUESTS_PER_MINUTE) {
      return json({ error: 'rate_limited' }, 429, { 'Retry-After': String(Math.ceil((windowEnds - timestamp) / 1000)) });
    }
    requests += 1;

    if (nearby) {
      const result = await lookupNearby(nearby, publicKey, request.signal, fetchData);
      const subject = nearby.subject;
      const web = !result.facilities.length && isPoliceSubject(subject) && tavilyKey ?
        await searchPoliceReferences(subject, nearby.regions[0], tavilyKey, request.signal, fetchData ?? fetch) : undefined;
      const output = { ...result, web };
      if (secrets.some((secret) => JSON.stringify(output).includes(secret))) return errorResponse('unavailable');
      return json(output);
    }
    if (!payload || !instructions?.trim() || !key) return errorResponse('unavailable');

    let messages: Message[] = [];
    let context: ConsultationContext = {};
    if (payload.kind === 'message') {
      const state = payload.conversationToken === undefined ? { messages: [], context } : await openConversation(payload.conversationToken, key, timestamp);
      if (state === null) return errorResponse('invalid_session');
      context = state.context;
      messages = recentMessages([...state.messages, { role: 'user', content: payload.content }]);
    }

    if (messages.some((message) => secrets.some((secret) => message.content.includes(secret)))) return errorResponse('invalid_request');
    const answer = await askOpenRouter(messages, key, instructions, request.signal, fetchResponse, publicKey, fetchData, context, tavilyKey, secrets);
    if ('error' in answer) return errorResponse(answer.error);
    const output = JSON.stringify(answer);
    const answerTexts = [answer.text, ...(answer.choices?.options ?? []), answer.choices?.writeLabel, answer.choices?.skipLabel,
      ...(answer.recommendations ?? []).map(({ reason }) => reason)];
    if (secrets.some((secret) => output.includes(secret)) || privateLines.some((line) => answerTexts.some((text) => text?.includes(line)))) return errorResponse('empty_response');
    try {
      const conversationToken = await sealConversation([...messages, { role: 'assistant', content: answer.text }], key, now(), context);
      return json({ ...answer, conversationToken });
    } catch {
      return errorResponse('unavailable');
    }
  };
}
