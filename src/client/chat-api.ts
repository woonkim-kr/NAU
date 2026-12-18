import { isChatErrorCode, isRecord, type ChatAnswer, type ChatErrorCode, type ChatRequest } from '../shared/chat.ts';
import { isNearbySubject } from '../shared/welfare.ts';
import { emergencyKeys, speechLanguage, type EmergencyService } from '../shared/support.ts';

export class ChatRequestError extends Error {
  readonly code: ChatErrorCode;

  constructor(code: ChatErrorCode) {
    super(code);
    this.code = code;
  }
}

export async function requestChat(payload: ChatRequest, signal: AbortSignal): Promise<ChatAnswer> {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = isRecord(data) && isChatErrorCode(data.error) ? data.error : 'unavailable';
    throw new ChatRequestError(error);
  }
  if (!isRecord(data) || typeof data.text !== 'string' || !data.text.trim() ||
      typeof data.conversationToken !== 'string' || !data.conversationToken) throw new ChatRequestError('empty_response');
  return { text: data.text, conversationToken: data.conversationToken, welfare: data.welfare as ChatAnswer['welfare'],
    choices: data.choices as ChatAnswer['choices'], nearby: isNearbySubject(data.nearby) ? data.nearby : undefined,
    language: speechLanguage(data.language), emergency: Array.isArray(data.emergency) ? data.emergency.filter((item): item is EmergencyService =>
      emergencyKeys.some((key) => item === key)) : undefined,
    recommendations: Array.isArray(data.recommendations) ? data.recommendations : undefined,
    web: isRecord(data.web) && Array.isArray(data.web.references) ? data.web as ChatAnswer['web'] : undefined };
}
