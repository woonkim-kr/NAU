import { MAX_USER_CHARS, type ChatAnswer, type ChatErrorCode, type ChatRequest, type Message } from '../shared/chat.ts';
import { ChatRequestError } from './chat-api.ts';

type ChatMessage = Message & Omit<ChatAnswer, 'text' | 'conversationToken'>;

type ChatState = {
  messages: ChatMessage[];
  phase: 'ready' | 'starting' | 'sending';
  queued: string | null;
  failure: { kind: ChatRequest['kind']; code: ChatErrorCode } | null;
  started: boolean;
  openingFallback: boolean;
};

type RequestChat = (payload: ChatRequest, signal: AbortSignal) => Promise<ChatAnswer>;

function initialState(): ChatState {
  return { messages: [], phase: 'ready', queued: null, failure: null, started: false, openingFallback: false };
}

export function createChatSession(requestChat: RequestChat) {
  let state = initialState();
  let pending: AbortController | null = null;
  let conversationToken: string | undefined;
  const listeners = new Set<() => void>();

  function publish(next: ChatState) {
    state = next;
    for (const listener of listeners) listener();
  }

  async function run(kind: ChatRequest['kind'], messages: ChatMessage[], openingFallback = state.openingFallback) {
    const active = new AbortController();
    pending = active;
    publish({ ...state, messages, phase: kind === 'start' ? 'starting' : 'sending', queued: null, failure: null,
      started: state.started || kind === 'message', openingFallback });

    let answer: ChatAnswer | undefined;
    let failure: ChatState['failure'] = null;
    try {
      const payload: ChatRequest = kind === 'start' ? { kind } : {
        kind, content: messages.at(-1)!.content, ...(conversationToken && { conversationToken }),
      };
      answer = await requestChat(payload, active.signal);
    } catch (error) {
      failure = { kind, code: error instanceof ChatRequestError ? error.code : 'connection' };
    }

    if (pending !== active) return;
    pending = null;
    if (answer) conversationToken = answer.conversationToken;
    const nextMessages: ChatMessage[] = answer ? [...messages, { role: 'assistant', content: answer.text,
      ...(answer.welfare && { welfare: answer.welfare }), ...(answer.choices && { choices: answer.choices }),
      ...(answer.nearby && { nearby: answer.nearby }), ...(answer.language && { language: answer.language }),
      ...(answer.emergency && { emergency: answer.emergency }), ...(answer.recommendations && { recommendations: answer.recommendations }),
      ...(answer.web && { web: answer.web }) }] : messages;
    const { queued } = state;
    const nextOpeningFallback = kind === 'start' ? Boolean(failure) : state.openingFallback;
    if (kind === 'start' && queued !== null) {
      void run('message', [...nextMessages, { role: 'user', content: queued }], nextOpeningFallback);
      return;
    }
    publish({ ...state, messages: nextMessages, phase: 'ready', queued: null, failure, openingFallback: nextOpeningFallback });
  }

  function cancel() {
    pending?.abort();
    pending = null;
  }

  function send(draft: string) {
    const content = draft.trim();
    if (!content || content.length > MAX_USER_CHARS || state.failure?.kind === 'message') return false;
    if (state.phase === 'starting' && state.queued === null) {
      publish({ ...state, queued: content, started: true });
      return true;
    }
    if (pending) return false;
    void run('message', [...state.messages, { role: 'user', content }]);
    return true;
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start() {
      if (!pending && !state.failure && state.messages.length === 0) void run('start', []);
    },
    send,
    choose(message: ChatMessage, choice: string | null) {
      if (state.phase !== 'ready' || state.messages.at(-1) !== message || !message.choices) return false;
      if (choice !== null && !message.choices.options.includes(choice)) return false;
      return send(choice ?? message.choices.skipLabel ?? '답변하고 싶지 않아요');
    },
    retry() {
      if (!pending && state.failure) void run(state.failure.kind, state.messages);
    },
    editFailedMessage() {
      const last = state.messages.at(-1);
      if (state.failure?.kind !== 'message' || last?.role !== 'user') return null;
      publish({ ...state, messages: state.messages.slice(0, -1), failure: null });
      return last.content;
    },
    reset() {
      cancel();
      conversationToken = undefined;
      publish(initialState());
      void run('start', []);
    },
    clear() {
      cancel();
      conversationToken = undefined;
      publish(initialState());
    },
    cancel,
  };
}
