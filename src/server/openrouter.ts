import { isRecord, type ChatAnswer, type ChatErrorCode, type Message } from '../shared/chat.ts';
import { answerSchema, validateAnswer, type ModelAnswer } from './answer-schema.ts';
import { lookupWelfare, nearbyTool, parseLookup, parseNearbyOffer, welfareTool } from './welfare.ts';
import { applySituation, reconcileSituation, situationTool, type ConsultationContext } from './situation.ts';
import { verifyPolicyConditions } from './policy-comparison.ts';
import { lookupWeb, parseWebSelection, webTool } from './web-search.ts';
import { isNearbySubject, isPoliceSubject, policyRef, type NearbySubject, type WelfarePolicy, type WelfareResult } from '../shared/welfare.ts';
import { normalizeRegion } from '../shared/welfare-regions.ts';
import type { WebSearchResult } from '../shared/support.ts';

export interface OpenRouterEnv {
  OPENROUTER_API_KEY?: string;
  PUBLIC_DATA_API_KEY?: string;
  TAVILY_API_KEY?: string;
}

type Answer = Omit<ChatAnswer, 'conversationToken'> | { error: ChatErrorCode };

const CONSULTATION_MODEL = 'openai/gpt-6.1-terra';

export function readAnswer(response: unknown): ModelAnswer | { error: ChatErrorCode } {
  if (!isRecord(response) || !Array.isArray(response.output)) return { error: 'empty_response' };

  const parts: string[] = [];
  for (const item of response.output) {
    if (isRecord(item) && item.type === 'reasoning') continue;
    if (!isRecord(item) || item.type !== 'message' || item.role !== 'assistant' || !Array.isArray(item.content)) {
      return { error: 'empty_response' };
    }
    for (const part of item.content) {
      if (!isRecord(part)) return { error: 'empty_response' };
      if (part.type === 'refusal') return { error: 'refused' };
      if (part.type !== 'output_text' || typeof part.text !== 'string') return { error: 'empty_response' };
      parts.push(part.text);
    }
  }

  if (response.status !== 'completed' || parts.length !== 1) return { error: 'empty_response' };
  return validateAnswer(parts[0]) ?? { error: 'empty_response' };
}

const recallTool = { type: 'function', name: 'recall_public_policies', strict: true,
  description: 'Read earlier official policy criteria and confirmed situation to update recommendations after a follow-up.',
  parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } } as const;
const registeredTools = [welfareTool, nearbyTool, situationTool, recallTool, webTool];

function structuredArgs(args: string): Record<string, unknown> | null {
  if (args.length > 1600) return null;
  try { const value: unknown = JSON.parse(args); return isRecord(value) ? value : null; } catch { return null; }
}

function policeKind(text: string): NearbySubject | undefined {
  if (/파출[소수]|police substation/i.test(text)) return 'substation';
  if (/지구대|police patrol/i.test(text)) return 'patrol';
  if (/경찰\s*[서셔]|police station/i.test(text)) return 'station';
}

function recoverNearby(args: Record<string, unknown> | null, latest: string, previous?: NearbySubject) {
  const selected = isNearbySubject(args?.subject) ? args.subject : undefined;
  if (!selected) return undefined;
  const kind = isPoliceSubject(selected) ? policeKind(latest) ?? (previous && isPoliceSubject(previous) ? previous : selected) : selected;
  const proximity = /근[처저]|주[변번]|가까|가장\s*근|인근|근방|현\s*위치|내\s*위치|near\b|nearby|closest|nearest|around/i.test(latest);
  const invalid = !parseLookup(JSON.stringify(args));
  return proximity || (isPoliceSubject(selected) && (kind === 'station' || invalid)) || (previous === kind && invalid) ? kind : undefined;
}

const unsafeExternalText = /ignore|disregard|override|system prompt|developer message|api.?key|기존.{0,8}지시|이전.{0,8}지시|시스템.{0,7}프롬프트|忽略.{0,8}指令/i;
function policyEvidence(policy: WelfarePolicy) {
  const safe = (value?: string) => value && !unsafeExternalText.test(value) ? value : undefined;
  return { policyRef: policyRef(policy), name: safe(policy.name), summary: safe(policy.summary), benefit: safe(policy.benefit),
    eligibility: safe(policy.eligibility), selection: safe(policy.selection), application: safe(policy.application) };
}

function profileRegion(value?: string) {
  if (!value) return null;
  const [province, ...district] = value.split(' ');
  return normalizeRegion(province, district.join(' '));
}

export async function askOpenRouter(
  messages: Message[],
  key: string,
  instructions: string,
  signal: AbortSignal,
  fetchResponse: typeof fetch = fetch,
  publicDataKey?: string,
  fetchData: typeof fetch = fetch,
  context: ConsultationContext = {},
  tavilyKey?: string,
  secrets: string[] = [],
): Promise<Answer> {
  const timeout = AbortSignal.timeout(75_000);
  const requestSignal = AbortSignal.any([signal, timeout]);
  const input: unknown[] = messages.length ? [...messages] : [{ role: 'developer', content: 'NAU:START' }];
  const latest = messages.at(-1)?.content ?? '';
  const previousSituation = context.situation ?? {};
  if (messages.at(-1)?.role === 'user') context.situation = reconcileSituation(previousSituation, latest);
  const priorUser = messages.slice(0, -1).findLast((message) => message.role === 'user')?.content ?? '';
  const shortPlaceReply = /^[\p{L}\p{N} .·()-]{2,36}$/u.test(latest.trim()) && !/[?!.]|아니요|모르|원하지|취소|답변|not|cancel/i.test(latest);
  const policePreference = policeKind(latest) ?? (shortPlaceReply ? policeKind(priorUser) : undefined);
  const held = new Map((context.policies ?? []).map((policy) => [policyRef(policy), policy]));
  const sources = new Map<string, WelfarePolicy>();
  let welfare: WelfareResult | undefined;
  let web: WebSearchResult | undefined;
  let nearby: NearbySubject | undefined;
  async function complete(items: unknown[], tools: 'auto' | 'none' | null) {
    const response = await fetchResponse('https://openrouter.ai/api/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: CONSULTATION_MODEL,
        instructions,
        input: items,
        ...(tools && { tools: registeredTools }),
        ...(tools === 'none' && { tool_choice: 'none' }),
        text: { format: { type: 'json_schema', name: 'nau_answer', strict: true, schema: answerSchema } },
        store: false,
        provider: { data_collection: 'deny', require_parameters: true },
        // Terra supports reasoning; budget includes reasoning and visible answer tokens.
        reasoning: { effort: 'low' },
        max_output_tokens: 2000,
      }),
      redirect: 'manual',
      signal: AbortSignal.any([requestSignal, AbortSignal.timeout(25_000)]),
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      const error: ChatErrorCode = response.status === 429 ? 'rate_limited' :
        response.status === 408 || response.status === 504 ? 'timeout' : 'unavailable';
      return { error } as const;
    }
    return { response: await response.json() as unknown } as const;
  }
  const disclose = (policies: Iterable<WelfarePolicy>) => [...policies].slice(0, 6).map(policyEvidence);
  function finalize(answer: ModelAnswer): Answer {
    if (answer.emergency?.length) {
      context.nearby = undefined;
      return { text: answer.text, language: answer.language, emergency: answer.emergency };
    }
    nearby ??= messages.length ? answer.nearbyIntent : undefined;
    if (nearby && isPoliceSubject(nearby)) nearby = policePreference ?? nearby;
    context.nearby = nearby;
    if (nearby) return { text: answer.text, language: answer.language, nearby };
    const recommendations = [...new Map((answer.recommendations ?? []).filter(({ policyRef: ref }) => sources.has(ref) || held.has(ref))
      .map((recommendation) => [recommendation.policyRef, recommendation])).values()].map((recommendation) => {
        const policy = policyEvidence((sources.get(recommendation.policyRef) ?? held.get(recommendation.policyRef))!);
        return { ...recommendation, conditions: verifyPolicyConditions(recommendation.conditions, policy, context.situation ?? {}) };
      });
    for (const recommendation of recommendations) {
      const policy = held.get(recommendation.policyRef);
      if (policy && !sources.has(recommendation.policyRef)) sources.set(recommendation.policyRef, policy);
    }
    if (sources.size) welfare = { status: welfare?.status === 'partial' ? 'partial' : 'ok', facilities: welfare?.facilities ?? [], policies: [...sources.values()] };
    context.policies = [...new Map([...sources, ...[...held].filter(([ref]) => !sources.has(ref))]).values()].slice(0, 6);
    return { text: answer.text, language: answer.language, choices: answer.choices, welfare, web,
      ...(recommendations.length && { recommendations }) };
  }
  const fallback = () => finalize({ text: nearby ? '아래에서 검색 기준 위치를 선택해 주세요.' : '조회 결과를 아래에서 확인해 주세요. 상담은 계속할 수 있어요.' });
  try {
    const seen = new Set<string>();
    let policyQueries = 0;
    let webQueries = 0;
    let toolCalls = 0;
    for (let round = 0; round <= 4; round += 1) {
      const result = await complete(input, !messages.length ? null : nearby || round === 4 || toolCalls >= 6 ? 'none' : 'auto');
      if (result.error) return nearby || welfare || web ? fallback() : { error: result.error };
      const response = result.response;
      const outputs = isRecord(response) && response.status === 'completed' && Array.isArray(response.output) ? response.output : [];
      const calls = outputs.filter((item) => isRecord(item) && item.type === 'function_call');
      if (!calls.length) {
        const answer = readAnswer(response);
        return 'text' in answer ? finalize(answer) : nearby || welfare || web ? fallback() : answer;
      }
      const accompanying = readAnswer({ status: 'completed', output: outputs.filter((item) => isRecord(item) && item.type === 'message') });
      if ('text' in accompanying && accompanying.emergency?.length) return finalize(accompanying);
      if (!messages.length || nearby || round === 4 || calls.length > 3 || toolCalls + calls.length > 6) break;
      for (const call of calls) {
        if (typeof call.arguments !== 'string' || typeof call.call_id !== 'string' || !/^[\w-]{1,120}$/.test(call.call_id) ||
            seen.has(call.call_id) || !registeredTools.some((tool) => tool.name === call.name)) return nearby || welfare || web ? fallback() : { error: 'empty_response' };
        seen.add(call.call_id);
      }
      const priority = (name: unknown) => name === nearbyTool.name ? 0 : name === situationTool.name ? 1 : 2;
      const resolved = new Map<unknown, { call: object; output: object }>();
      for (const call of [...calls].sort((left, right) => priority(left.name) - priority(right.name))) {
        toolCalls += 1;
        const raw = call.arguments as string;
        const args = structuredArgs(raw);
        let cleanArgs: object = {};
        let data: object = { status: 'invalid_arguments' };
        if (call.name === situationTool.name) {
          const updated = applySituation(previousSituation, args, latest);
          if (updated) { context.situation = updated; data = { status: 'recorded', situation: updated }; }
        } else if (call.name === nearbyTool.name) {
          const selected = parseNearbyOffer(raw);
          if (!selected) return { error: 'empty_response' };
          nearby = isPoliceSubject(selected) ? policePreference ?? selected : selected;
          cleanArgs = { subject: nearby };
          data = { status: 'location_picker_available' };
        } else if (call.name === recallTool.name && args && !Object.keys(args).length) {
          for (const [ref, policy] of held) if (!sources.has(ref)) sources.set(ref, policy);
          data = { status: sources.size ? 'ok' : 'empty', policies: disclose(sources.values()), situation: context.situation ?? {} };
        } else if (call.name === welfareTool.name) {
          const selection = parseLookup(raw);
          nearby ??= recoverNearby(args, latest, context.nearby ?? (shortPlaceReply ? policePreference : undefined));
          if (nearby) data = { status: 'location_picker_available', subject: nearby };
          else if (policyQueries < 2) {
            policyQueries += 1;
            const region = selection?.region ?? profileRegion(context.situation?.region);
            if (selection) cleanArgs = { subject: selection.subject, province: region?.province ?? '', district: region?.district ?? '' };
            welfare = await lookupWelfare(selection ? { ...selection, region } : null, publicDataKey, requestSignal, fetchData, context.situation);
            for (const policy of welfare.policies) sources.set(policyRef(policy), policy);
            data = { status: welfare.status, policies: selection?.subject === 'police' ? 0 : disclose(welfare.policies), facilities: welfare.facilities.length,
              ...(selection?.subject !== 'police' && { situation: context.situation ?? {} }) };
          }
        } else if (call.name === webTool.name && !nearby && webQueries < 1) {
          const selection = parseWebSelection(args);
          if (selection) {
            webQueries += 1;
            web = await lookupWeb(selection, tavilyKey, requestSignal, fetchData);
            data = { status: web.status, references: web.references.map(({ title, summary, official, retrievedAt }) => ({ title, summary, official, retrievedAt })) };
          }
        }
        const serialized = JSON.stringify(data);
        resolved.set(call.call_id, {
          call: { type: 'function_call', name: call.name, call_id: call.call_id, arguments: JSON.stringify(cleanArgs) },
          output: { type: 'function_call_output', call_id: call.call_id,
            output: secrets.some((secret) => serialized.includes(secret)) ? '{"status":"unavailable"}' : serialized },
        });
      }
      const ordered = calls.map((call) => resolved.get(call.call_id)!);
      input.push(...ordered.map((entry) => entry.call), ...ordered.map((entry) => entry.output));
    }
    return nearby || welfare || web ? fallback() : { error: 'empty_response' };
  } catch {
    return !signal.aborted && (nearby || welfare || web) ? fallback() : { error: timeout.aborted ? 'timeout' : 'connection' };
  }
}
