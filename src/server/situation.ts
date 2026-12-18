import { isRecord } from '../shared/chat.ts';
import { isNearbySubject, type NearbySubject, type WelfarePolicy } from '../shared/welfare.ts';
import { parseRegion, provinceNames, provinces } from '../shared/welfare-regions.ts';

const categories = {
  ageBand: ['minor', 'young_adult', 'adult', 'older_adult'],
  household: ['alone', 'couple', 'single_parent', 'family_with_children', 'other'],
  income: ['none', 'irregular', 'insufficient', 'stable'],
  employment: ['employed', 'unemployed', 'self_employed', 'student', 'retired'],
  housing: ['rent', 'owned', 'temporary', 'unhoused', 'other'],
  disability: ['yes', 'no'],
  care: ['needs_care', 'caregiver', 'none'],
} as const;
const numeric = ['age', 'householdSize'] as const;
const fields = [...Object.keys(categories), ...numeric, 'region'];
type Category = keyof typeof categories;
export type Situation = Partial<{ [Field in Category]: typeof categories[Field][number] } & { age: number; householdSize: number; region: string }>;
export type ConsultationContext = { situation?: Situation; policies?: WelfarePolicy[]; nearby?: NearbySubject };
export const situationVersion = 1;

export const situationTool = {
  type: 'function', name: 'record_situation', strict: true,
  description: 'Record explicit first-person welfare facts from the latest message using verbatim evidence. No names, addresses or identifiers. Use unknown only for an explicit withdrawal or correction. ' +
    Object.entries(categories).map(([field, values]) => `${field}: ${values.join('/')}`).join('; ') +
    '; age and householdSize are explicit decimal integers; region is canonical province plus optional district only.',
  parameters: { type: 'object', additionalProperties: false, required: ['facts'], properties: {
    facts: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'object', additionalProperties: false, required: ['field', 'value', 'evidence'],
      properties: { field: { type: 'string', enum: fields }, value: { type: 'string', maxLength: 45 }, evidence: { type: 'string', minLength: 2, maxLength: 120 } } } },
  } },
} as const;

type Field = keyof Situation;
type Change = { field: Field; value?: string | number; statement: string };
type Declaration = [field: Category, value: string, korean: RegExp, english: RegExp];
const declarations: Declaration[] = [
  ['ageBand', 'minor', /^미성년자$/, /^a minor$/],
  ['ageBand', 'young_adult', /^청년$/, /^a young adult$/],
  ['ageBand', 'adult', /^성인$/, /^an adult$/],
  ['ageBand', 'older_adult', /^노인$/, /^an older adult$/],
  ['household', 'alone', /^1인 가구$/, /^a one-person household$/],
  ['household', 'couple', /^(?:부부|부부 가구)$/, /^in a two-person household with my spouse$/],
  ['household', 'single_parent', /^한부모(?: 가구)?$/, /^a single parent$/],
  ['household', 'family_with_children', /^자녀가 있는 가구$/, /^in a household with children$/],
  ['income', 'none', /^소득이 없(?:습니다|어요)$/, /^(?:have no income|do not have (?:any )?income)$/],
  ['income', 'irregular', /^소득이 불규칙$/, /^have irregular income$/],
  ['income', 'insufficient', /^소득이 부족$/, /^have insufficient income$/],
  ['income', 'stable', /^소득이 일정$/, /^have stable income$/],
  ['employment', 'employed', /^(?:취업(?: 상태)?|재직 중|직장인|직장에 다니(?:고 있)?(?:습니다|어요)|일하고 있(?:습니다|어요))$/, /^(?:am employed|have a job|am working)$/],
  ['employment', 'unemployed', /^(?:무직|실업 상태|미취업(?: 상태)?|직업이 없(?:습니다|어요))$/, /^(?:am unemployed|have no job|do not have a job)$/],
  ['employment', 'self_employed', /^자영업자$/, /^am self-employed$/],
  ['employment', 'student', /^학생$/, /^am a student$/],
  ['employment', 'retired', /^은퇴(?:한 상태|했(?:어요|습니다))$/, /^am retired$/],
  ['housing', 'rent', /^(?:월세|전세|임대주택)(?:로|에|에서) 살(?:고 있)?(?:아요|습니다|어요)$/, /^(?:rent my home|am a tenant)$/],
  ['housing', 'owned', /^(?:자가|제 집)에 살(?:고 있)?(?:아요|습니다|어요)$/, /^own and live in my home$/],
  ['housing', 'temporary', /^임시 거처에 살(?:고 있)?(?:아요|습니다|어요)$/, /^am in temporary housing$/],
  ['housing', 'unhoused', /^(?:집이|거처가) 없(?:습니다|어요)$/, /^am homeless$/],
  ['disability', 'yes', /^장애가 있(?:습니다|어요)$/, /^have a disability$/],
  ['disability', 'no', /^장애가 없(?:습니다|어요)$/, /^(?:have no disability|do not have a disability)$/],
  ['care', 'needs_care', /^돌봄이 필요$/, /^need care$/],
  ['care', 'caregiver', /^돌봄 제공자$/, /^am a caregiver$/],
  ['care', 'none', /^돌봄이 필요하지 않(?:습니다|아요)$/, /^do not need care$/],
];
const koreanSelf = /^(저는|제가|나는|내가|제 나이는|내 나이는|제 소득은|내 소득은|저희 가구는|우리 가구는)\s+/;
const reported = /["“”「」『』`]|\b(?:if|maybe|perhaps|pretend|hypothetical|fictional|roleplay|imagine|suppose|quote|said that|says that|what .{1,40} (?:said|wrote|says)|for example|not sure)\b|가정(?:이|해|하|한)|만약|예를 들|가령|역할극|인용|라고 (?:했|말|가정|가르|상상|쓰|기록)|라는 (?:예시|가정)|아마도|확실하지 않/i;
const withdrawalNames: Record<Field, RegExp> = {
  age: /^(?:제 |내 )?(?:나이|연령)(?: 정보)?$|^my age$/i,
  ageBand: /^(?:제 |내 )?연령대(?: 정보)?$|^my age band$/i,
  householdSize: /^(?:제 |내 |저희 )?가구원 수(?: 정보)?$|^my household size$/i,
  household: /^(?:제 |내 |저희 )?가구 구성(?: 정보)?$|^my household composition$/i,
  income: /^(?:제 |내 )?소득(?: 상황| 정보)?$|^my income(?: information)?$/i,
  employment: /^(?:제 |내 )?(?:취업 상태|고용 상태|직업|취업 여부|고용 정보)(?: 정보)?$|^my employment(?: status| information)?$/i,
  housing: /^(?:제 |내 )?주거(?: 형태| 정보)?$|^my housing(?: status| information)?$/i,
  region: /^(?:제 |내 )?거주 지역(?: 정보)?$|^my region$/i,
  disability: /^(?:제 |내 )?장애(?: 여부| 정보)?$|^my disability(?: status)?$/i,
  care: /^(?:제 |내 )?돌봄(?: 필요 여부| 정보)?$|^my care needs$/i,
};

function declaration(text: string): { field: Field; value: string | number } | undefined {
  const self = text.match(koreanSelf);
  const korean = self && text.slice(self[0].length).replace(/^현재\s+|^지금\s+/, '');
  const englishBody = text.toLowerCase().replace(/^i['’]m /, 'i am ').match(/^i (.+)$/)?.[1].replace(/^currently /, '').replace(/^am currently /, 'am ');
  const englishSize = text.match(/^my household (?:has|contains) (\d{1,2}) (?:members|people)$/i)?.[1];
  if (englishSize && Number(englishSize) >= 1 && Number(englishSize) <= 30) return { field: 'householdSize', value: Number(englishSize) };
  if (!korean && !englishBody) return;
  const age = korean?.match(/^(?:만\s*)?(\d{1,3})\s*(?:세|살)(?:입니다|이에요|예요)$/)?.[1] ?? englishBody?.match(/^am (\d{1,3}) years? old$/)?.[1];
  if (age !== undefined && Number(age) <= 120 && !/가구|소득/.test(self?.[1] ?? '')) return { field: 'age', value: Number(age) };
  const size = korean?.match(/^(\d{1,2})\s*(?:인\s*가구(?:입니다|예요)|명(?:입니다|이에요|예요))$/)?.[1];
  if (size && Number(size) >= 1 && Number(size) <= 30 && (korean?.includes('가구') || self?.[1].endsWith('가구는'))) return { field: 'householdSize', value: Number(size) };
  if (korean && !/나이|가구|소득/.test(self?.[1] ?? '')) {
    const location = korean.match(/^([가-힣]+)(?:\s+([가-힣]+))?에(?:서)?\s*(?:살아요|삽니다|살고 있어요|거주합니다|거주해요)$/);
    if (location) {
      for (const province of provinces) {
        const region = parseRegion(province, location[2] ?? '');
        if (region && provinceNames(region.province).includes(location[1])) return { field: 'region', value: [region.province, region.district].filter(Boolean).join(' ') };
      }
    }
  }
  for (const [field, value, ko, en] of declarations) {
    const subject = self?.[1] ?? '';
    const permitted = !/나이|가구|소득/.test(subject) || (subject.includes('가구') && field === 'household') || (subject.includes('소득') && field === 'income');
    const suffixless = korean?.replace(/(?:입니다|이에요|예요|합니다|해요)$/, '');
    if ((korean && permitted && (ko.test(korean) || ko.test(suffixless ?? ''))) || (englishBody && en.test(englishBody))) return { field, value };
  }
}

function changesFrom(current: Situation, latest: string): Change[] {
  if (reported.test(latest)) return [];
  const changes: Change[] = [];
  for (const sentence of latest.match(/[^.!?。！？\n]+[.!?。！？]?/g) ?? []) {
    if (/[?？]$/.test(sentence)) continue;
    const statement = sentence.trim();
    const text = statement.normalize('NFKC').replace(/\s+/g, ' ').replace(/[.!。！]$/, '').trim().replace(/^(?:네|예|정정할게요|yes|actually),\s*/i, '');
    const withdrawal = text.match(/^(.+?)(?:을|를) (?:삭제해 주세요|지워 주세요|철회합니다|정정합니다|말하고 싶지 않아요|공개하지 않겠습니다)$/)?.[1] ??
      text.match(/^(?:please )?(?:forget|remove|delete|withdraw) (my .+)$/i)?.[1];
    if (withdrawal) {
      for (const field of fields as Field[]) if (withdrawalNames[field].test(withdrawal)) changes.push({ field, statement });
      continue;
    }
    const corrected = text.match(/^((?:저는|나는|제가|내가) )(.+?)(?:이|가)? 아니라 (.+)$/);
    const positive = declaration(corrected ? `${corrected[1]}${corrected[3]}` : text);
    if (positive) { changes.push({ ...positive, statement }); continue; }
    const negation = text.match(/^(.+?)(?:이|가) (?:아닙니다|아니에요)$/)?.[1] ?? text.match(/^i (?:am not|am no longer) (.+)$/i)?.[1];
    if (negation) {
      const previous = declaration(/^i /i.test(text) ? `I am ${negation}` : `${negation}입니다`);
      if (previous && mergeSituation(current, changes)[previous.field] === previous.value) changes.push({ field: previous.field, statement });
    }
  }
  return changes;
}

function mergeSituation(current: Situation, changes: Change[]): Situation {
  const result: Record<string, unknown> = { ...current };
  for (const { field, value } of changes) {
    if (field === 'age' || field === 'ageBand') delete result[field === 'age' ? 'ageBand' : 'age'];
    if (value === undefined) delete result[field];
    else result[field] = value;
  }
  return result as Situation;
}

export function reconcileSituation(current: Situation, latest: string): Situation {
  return mergeSituation(current, changesFrom(current, latest));
}

export function applySituation(current: Situation, args: unknown, latest: string): Situation | null {
  if (!isRecord(args) || Object.keys(args).length !== 1 || !Array.isArray(args.facts) || !args.facts.length || args.facts.length > 6) return null;
  const changes = changesFrom(current, latest);
  const seen = new Set<string>();
  for (const fact of args.facts) {
    if (!isRecord(fact) || Object.keys(fact).length !== 3 || typeof fact.field !== 'string' || seen.has(fact.field) ||
        typeof fact.value !== 'string' || fact.value.length > 45 || typeof fact.evidence !== 'string' ||
        fact.evidence.trim().length < 2 || fact.evidence.length > 120) return null;
    const evidence = fact.evidence.trim();
    const change = changes.findLast((entry) => entry.field === fact.field);
    if (!change || (change.value === undefined ? 'unknown' : String(change.value)) !== fact.value || !change.statement.includes(evidence)) return null;
    seen.add(fact.field);
  }
  return mergeSituation(current, changes);
}

export function readContext(value: unknown): ConsultationContext {
  if (!isRecord(value)) return {};
  return { situation: value.situationVersion === situationVersion && isRecord(value.situation) ? value.situation as Situation : undefined,
    policies: Array.isArray(value.policies) ? value.policies.slice(0, 6) : undefined,
    nearby: isNearbySubject(value.nearby) ? value.nearby : undefined };
}
