import type { NearbySubject, WelfareResult } from './welfare.ts';
import type { EmergencyService, PolicyRecommendation, WebSearchResult } from './support.ts';

export const MAX_USER_CHARS = 2_000;
export const MAX_ASSISTANT_CHARS = 8_000;
export const MAX_HISTORY_MESSAGES = 40;
export const MAX_HISTORY_CHARS = 24_000;

export type Message = {
  role: 'user' | 'assistant';
  content: string;
};

export type ChatRequest = { kind: 'start' } | { kind: 'message'; content: string; conversationToken?: string };
export type ChoiceCard = { options: string[]; writeLabel?: string; skipLabel?: string };
export type ChatAnswer = { text: string; conversationToken: string; welfare?: WelfareResult; choices?: ChoiceCard; nearby?: NearbySubject;
  language?: string; emergency?: EmergencyService[]; recommendations?: PolicyRecommendation[]; web?: WebSearchResult };

export const chatErrors = {
  invalid_request: '요청을 처리할 수 없어요. 메시지를 확인하고 다시 보내 주세요.',
  invalid_session: '이전 상담을 계속할 수 없어요. 새 상담을 시작해 주세요.',
  too_large: '메시지가 너무 길어요. 내용을 조금 줄여 주세요.',
  rate_limited: '요청이 잠시 몰렸어요. 잠시 후 다시 시도해 주세요.',
  unavailable: '상담 연결을 사용할 수 없어요. 잠시 후 다시 시도해 주세요.',
  connection: '상담 연결이 끊겼어요. 다시 시도해 주세요.',
  timeout: '답변이 늦어지고 있어요. 다시 시도해 주세요.',
  refused: '이 내용에는 답변하기 어려워요. 질문을 바꿔 다시 보내 보세요.',
  empty_response: 'AI의 답변이 도착하지 않았어요. 다시 시도해 주세요.',
} as const;

export type ChatErrorCode = keyof typeof chatErrors;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isChatErrorCode(value: unknown): value is ChatErrorCode {
  return typeof value === 'string' && Object.hasOwn(chatErrors, value);
}

