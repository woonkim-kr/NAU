import { isRecord } from '../shared/chat.ts';
import type { WebReference, WebSearchResult } from '../shared/support.ts';
import { parseRegion, provinces, type WelfareRegion } from '../shared/welfare-regions.ts';
import { publicText, readBounded } from './welfare.ts';

const topics = {
  welfare: '공식 복지 지원 제도 최신 신청 조건 절차',
  violence: '여성긴급전화 1366 해바라기센터 가정폭력 성폭력 공식 상담 안내',
  mental_health: '공공 정신건강복지센터 전문 심리상담 공식 지원 안내',
  multicultural: '다문화가족지원센터 다누리 공식 지원 안내',
  local_support: '지자체 복지정책 지원시설 공식 신청 안내',
  police_station: '경찰서 경찰청 민원 경찰관서 안내',
  police_patrol: '지구대 경찰청 민원 경찰관서 안내',
  police_substation: '파출소 경찰청 민원 경찰관서 안내',
} as const;
type Topic = keyof typeof topics;
type Selection = { topic: Topic; region: WelfareRegion | null };
const officialDomains = ['go.kr', 'or.kr', 'bokjiro.go.kr', '129.go.kr', 'police.go.kr', 'korea.kr', 'familynet.or.kr', 'liveinkorea.kr', 'women1366.kr', 'sunflowercenter.or.kr'];
const verifiedDomains = officialDomains.filter((domain) => domain !== 'or.kr');
const instructions = /ignore|disregard|override|system prompt|developer message|api.?key|이전.{0,10}지시|지침을.{0,5}무시|시스템.{0,7}프롬프트|비밀.{0,5}키|관리자.{0,7}명령|base64|忽略.{0,8}指令|以前の指示|إتجاهات النظام/i;
const privateSite = /보호시설|쉼터|피난처|은신처|비공개|가해자|safe.?house|shelter|refuge/i;
const phone = /(?:전화|문의|연락처|대표번호)\s*[:：]?\s*(0\d{1,3}-\d{3,4}-\d{4}|1\d{3}-\d{4})(?![\d-])/;
const address = /(?:^|\s)(?:도로명주소|주소|소재지)\s*[:：]\s*((?:[가-힣]+ ){1,5}[가-힣0-9·.\-]+(?:로|길|동|리|가) \d{1,5}(?:-\d{1,5})?)(?= |,|\(|$)/;

export const webTool = {
  type: 'function', name: 'search_public_web', strict: true,
  description: 'Search for public support where official public data is insufficient or newer information is needed. No raw query, names, case details or precise locations. Never look up confidential shelters. For nearby police, offer the location picker instead.',
  parameters: { type: 'object', additionalProperties: false, required: ['topic', 'province', 'district'], properties: {
    topic: { type: 'string', enum: Object.keys(topics).filter((topic) => !topic.startsWith('police_')) },
    province: { type: 'string', enum: ['', ...provinces] }, district: { type: 'string' },
  } },
} as const;

export function parseWebSelection(value: unknown): Selection | null {
  if (!isRecord(value) || Object.keys(value).length !== 3 || typeof value.topic !== 'string' || value.topic.startsWith('police_') || !Object.hasOwn(topics, value.topic)) return null;
  const region = parseRegion(value.province, value.district);
  if (!region && (value.province !== '' || value.district !== '')) return null;
  return { topic: value.topic as Topic, region };
}

function originMatches(host: string, domain: string) { return host === domain || host.endsWith(`.${domain}`); }

export async function lookupWeb(selection: Selection | null, key: string | undefined, signal: AbortSignal, fetchData = fetch): Promise<WebSearchResult> {
  const unavailable: WebSearchResult = { status: 'unavailable', references: [] };
  if (!key?.trim() || !selection) return unavailable;
  const { topic, region } = selection;
  const restricted = topic === 'violence';
  const police = topic.startsWith('police_');
  const domains = police ? ['police.go.kr'] : restricted ? verifiedDomains : officialDomains;
  const query = [region?.province, region?.district, topics[topic]].filter(Boolean).join(' ');
  try {
    const response = await fetchData('https://api.tavily.com/search', {
      method: 'POST', headers: { 'Authorization': `Bearer ${key.trim()}`, 'Content-Type': 'application/json' }, redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(7500)]), body: JSON.stringify({ query, topic: 'general',
        search_depth: 'basic', include_domains: domains, include_answer: false, include_raw_content: false, max_results: 6 }),
    });
    const data: unknown = JSON.parse(await readBounded(response));
    if (!isRecord(data) || !Array.isArray(data.results)) return unavailable;
    const retrievedAt = new Date().toISOString();
    const references: WebReference[] = [];
    for (const item of data.results.slice(0, 8)) {
      if (!isRecord(item) || typeof item.url !== 'string' || item.url.length > 800 || typeof item.content !== 'string') continue;
      const title = publicText(item.title, 120);
      const excerpt = publicText(item.content, 450);
      if (!title || !excerpt || instructions.test(`${title} ${item.content}`) || privateSite.test(`${title} ${item.url} ${item.content}`)) continue;
      let url: URL;
      try { url = new URL(item.url); } catch { continue; }
      if (url.protocol !== 'https:' || url.port || url.username || url.password || !domains.some((domain) => originMatches(url.hostname, domain))) continue;
      const official = verifiedDomains.some((domain) => originMatches(url.hostname, domain));
      if ((police || restricted) && !official) continue;
      for (const name of [...url.searchParams.keys()]) if (/^(?:utm_|fbclid|gclid)/i.test(name)) url.searchParams.delete(name);
      url.hash = '';
      if (references.some((reference) => reference.url === url.href)) continue;
      const summary = restricted ? '공개 상담 안내입니다. 상담 대상과 연결 방법은 공식 페이지에서 확인해 주세요.' : excerpt;
      references.push({ title, url: url.href, summary, official, retrievedAt,
        ...(!restricted && official && { publicPhone: excerpt.match(phone)?.[1], publicAddress: excerpt.match(address)?.[1] }) });
    }
    references.sort((left, right) => Number(right.official) - Number(left.official));
    return { status: references.length ? 'ok' : 'empty', references: references.slice(0, 4) };
  } catch { return unavailable; }
}

export function searchPoliceReferences(subject: 'station' | 'patrol' | 'substation' | 'police', region: WelfareRegion, key: string | undefined,
  signal: AbortSignal, fetchData: typeof fetch) {
  return lookupWeb({ topic: subject === 'patrol' ? 'police_patrol' : subject === 'substation' ? 'police_substation' : 'police_station', region }, key, signal, fetchData);
}
