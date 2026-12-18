import { isRecord, MAX_HISTORY_CHARS, MAX_HISTORY_MESSAGES, type Message } from '../shared/chat.ts';
import { readContext, situationVersion, type ConsultationContext } from './situation.ts';

export const MAX_TOKEN_CHARS = 200_000;
const IDLE_MS = 2 * 60 * 60 * 1000;
const IV_BYTES = 12;
const encoder = new TextEncoder();

async function conversationKey(secret: string) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('NA:U'), info: encoder.encode('conversation/v1') },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

export function recentMessages(messages: Message[]) {
  const recent: Message[] = [];
  let length = 0;
  for (const message of messages.slice(-MAX_HISTORY_MESSAGES).reverse()) {
    length += message.content.length;
    if (length > MAX_HISTORY_CHARS) break;
    recent.push(message);
  }
  return recent.reverse();
}

export async function sealConversation(messages: Message[], secret: string, now: number, context?: ConsultationContext) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const plaintext = encoder.encode(JSON.stringify({ expires: now + IDLE_MS, messages: recentMessages(messages),
    context: context && { ...context, situationVersion } }));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await conversationKey(secret), plaintext));
  let binary = String.fromCharCode(...iv);
  for (let offset = 0; offset < ciphertext.length; offset += 0x8000) {
    binary += String.fromCharCode(...ciphertext.subarray(offset, offset + 0x8000));
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export async function openConversation(token: string, secret: string, now: number): Promise<{ messages: Message[]; context: ConsultationContext } | null> {
  if (token.length > MAX_TOKEN_CHARS || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  try {
    const binary = atob(token.replaceAll('-', '+').replaceAll('_', '/'));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const iv = bytes.subarray(0, IV_BYTES);
    if (bytes.length <= IV_BYTES + 16) return null;
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await conversationKey(secret), bytes.subarray(IV_BYTES));
    const state: unknown = JSON.parse(new TextDecoder().decode(plaintext));
    if (!isRecord(state) || typeof state.expires !== 'number' || state.expires <= now || !Array.isArray(state.messages)) return null;
    return { messages: state.messages, context: readContext(state.context) };
  } catch {
    return null;
  }
}
