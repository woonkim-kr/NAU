import { Validator, type Schema } from '@cfworker/json-schema';
import { isRecord, MAX_ASSISTANT_CHARS, type ChoiceCard } from '../shared/chat.ts';
import { conditionKinds, emergencyKeys, speechLanguage, type EmergencyService, type PolicyRecommendation } from '../shared/support.ts';
import { isNearbySubject, nearbySubjects, type NearbySubject } from '../shared/welfare.ts';

export const answerSchema = {
  type: 'object',
  properties: {
    text: { type: 'string', minLength: 1, maxLength: MAX_ASSISTANT_CHARS },
    options: { type: 'array', maxItems: 5, items: { type: 'string', minLength: 1, maxLength: 90 } },
    writeLabel: { type: ['string', 'null'], maxLength: 65 },
    skipLabel: { type: ['string', 'null'], maxLength: 65 },
    language: { type: ['string', 'null'], maxLength: 30 },
    emergency: { type: 'array', maxItems: 2, items: { type: 'string', enum: [...emergencyKeys] } },
    nearbyIntent: { type: ['string', 'null'], enum: [null, ...nearbySubjects] },
    recommendations: { type: 'array', maxItems: 4, items: { type: 'object', additionalProperties: false,
      required: ['policyRef', 'reason', 'conditions'], properties: {
        policyRef: { type: 'string', pattern: '^(national|local):[A-Za-z0-9_-]{1,55}$' },
        reason: { type: 'string', minLength: 1, maxLength: 420 },
        conditions: { type: 'array', maxItems: 5, items: { type: 'object', additionalProperties: false, required: ['field', 'assessment', 'excerpt'],
          properties: { field: { type: 'string', enum: [...conditionKinds] }, assessment: { type: 'string', enum: ['matches', 'does_not_match', 'unknown'] },
            excerpt: { type: ['string', 'null'], maxLength: 160 } } } },
      } } },
  },
  required: ['text', 'options', 'writeLabel', 'skipLabel', 'language', 'emergency', 'nearbyIntent', 'recommendations'],
  additionalProperties: false,
} satisfies Schema;

const validator = new Validator({ ...answerSchema, required: ['text'] }, '2020-12', true);
const markup = /<\s*[!?/a-z]|&(?:lt|#0*60|#x0*3c);|```/i;
const link = /\b(?:[a-z][a-z\d+.-]*:\/\/|(?:mailto|tel|javascript|data|file):|www\.)|(?:[\p{L}\d-]+\.)+(?:com|org|net|gov|edu|mil|int|info|io|app|dev|test|example|[a-z]{2})(?![\p{L}\d-])|[\w.+-]+@[\p{L}\d.-]+/iu;
const contactNumber = /(?:\p{Nd}[\s()+.-]*){7,}|(?:\b(?:call|dial|tel|hotline)\b|전화|연락처|热线|通報)\s*[:：]?\s*\p{Nd}{3,}/iu;

function plainText(text: string) {
  const normalized = text.normalize('NFKC').replace(/\p{Cf}/gu, '');
  return !markup.test(normalized) && !link.test(normalized) && !contactNumber.test(normalized);
}

function buttonText(value: unknown, max: number) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}]/u.test(value)) return undefined;
  const text = value.trim();
  return text && text.length <= max && plainText(text) ? text : undefined;
}

export type ModelAnswer = { text: string; choices?: ChoiceCard; language?: string; emergency?: EmergencyService[];
  nearbyIntent?: NearbySubject; recommendations?: PolicyRecommendation[] };

export function validateAnswer(raw: string): ModelAnswer | null {
  if (raw.length > (MAX_ASSISTANT_CHARS + 6000) * 6 + 128) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.text !== 'string' || !validator.validate(value).valid) return null;
  const text = value.text.trim();
  if (!text || text.length > MAX_ASSISTANT_CHARS || !plainText(text)) return null;
  for (const label of [value.writeLabel, value.skipLabel]) {
    if (label !== undefined && label !== null && !buttonText(label, 65)) return null;
  }
  const options = Array.isArray(value.options) ? value.options.map((option) => buttonText(option, 90)) : [];
  if (options.some((option) => !option)) return null;
  const uniqueOptions = [...new Map((options as string[]).map((option) => [option.normalize('NFKC').toLowerCase(), option])).values()];
  const language = speechLanguage(value.language);
  const emergency = Array.isArray(value.emergency) ? [...new Set(value.emergency)] as EmergencyService[] : [];
  const recommendations = Array.isArray(value.recommendations) ? (value.recommendations as PolicyRecommendation[]).filter((recommendation) =>
    recommendation.reason.trim() && plainText(recommendation.reason) && !/[\p{Cc}\p{Cf}]/u.test(recommendation.reason)) : [];
  return { text, ...(language && { language }), ...(emergency.length && { emergency }),
    ...(recommendations.length && { recommendations }), ...(isNearbySubject(value.nearbyIntent) && { nearbyIntent: value.nearbyIntent }),
    ...(uniqueOptions.length >= 2 && { choices: { options: uniqueOptions, writeLabel: buttonText(value.writeLabel, 65), skipLabel: buttonText(value.skipLabel, 65) } }) };
}
