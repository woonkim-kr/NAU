import { isRecord } from '../shared/chat.ts';
import { isKoreanCoordinates, isNearbySubject, isPoliceSubject, nearbySubjects, type NearbySubject, type WelfareFacility, type WelfarePolicy, type WelfareResult } from '../shared/welfare.ts';
import { field, parsePublicXml } from './public-xml.ts';
import { addressInRegion, isDistrictRegion, parseRegion, provinceNames, provinces, type WelfareRegion } from '../shared/welfare-regions.ts';
import type { Situation } from './situation.ts';
import { stationDirectory, stationDirectoryDate } from './station-directory.ts';

const subjects = {
  housing: '주거', living: '생계', employment: '취업', care: '돌봄', disability: '장애인', medical: '의료비',
  family: '가족', multicultural: '다문화', youth: '청소년', police: '',
} as const;
type Subject = keyof typeof subjects;
type Selection = { subject: Subject; region: WelfareRegion | null };

export const welfareTool = {
  type: 'function', name: 'lookup_public_welfare',
  description: 'Look up welfare policies by subject and optional administrative district. Do not use for a nearby place, address, current position, or a police station; use offer_nearby_search for those instead.',
  strict: true,
  parameters: {
    type: 'object', additionalProperties: false, required: ['subject', 'province', 'district'],
    properties: {
      subject: { type: 'string', enum: Object.keys(subjects) },
      province: { type: 'string', enum: ['', ...provinces], description: 'User-confirmed province or empty for national policies only' },
      district: { type: 'string', description: 'Official city/county/district (시·군·구) name only, or empty; never a personal address' },
    },
  },
} as const;

export const nearbyTool = {
  type: 'function', name: 'offer_nearby_search',
  description: 'Use for any public facility search near a landmark, address, district or current position, including a place-name reply to a previous location question. Choose station for 경찰서, patrol for 지구대, substation for 파출소, police for unspecified police offices. This only opens a client-side picker; do not send the place here.',
  strict: true,
  parameters: { type: 'object', additionalProperties: false, required: ['subject'],
    properties: { subject: { type: 'string', enum: nearbySubjects } } },
} as const;

export function parseNearbyOffer(args: unknown): NearbySubject | null {
  if (typeof args !== 'string' || args.length > 128) return null;
  try {
    const value: unknown = JSON.parse(args);
    return isRecord(value) && Object.keys(value).length === 1 && isNearbySubject(value.subject) ? value.subject : null;
  } catch {
    return null;
  }
}

export function parseNearbyRequest(value: unknown): { subject: NearbySubject; regions: WelfareRegion[] } | null {
  if (!isRecord(value) || Object.keys(value).length !== 2 || !isNearbySubject(value.subject) ||
      !Array.isArray(value.regions) || value.regions.length < 1 || value.regions.length > 5) return null;
  const regions: WelfareRegion[] = [];
  for (const item of value.regions) {
    if (!isRecord(item) || Object.keys(item).length !== 2) return null;
    const region = parseRegion(item.province, item.district);
    if (!region || !isDistrictRegion(region) || regions.some((other) => other.province === region.province && other.district === region.district)) return null;
    regions.push(region);
  }
  return { subject: value.subject, regions };
}

const national = 'https://apis.data.go.kr/B554287/NationalWelfareInformationsV001';
const local = 'https://apis.data.go.kr/B554287/LocalGovernmentWelfareInformations';
const endpoints = {
  nationalList: `${national}/NationalWelfarelistV001`, nationalDetail: `${national}/NationalWelfaredetailedV001`,
  localList: `${local}/LcgvWelfarelist`, localDetail: `${local}/LcgvWelfaredetailed`,
  family: 'https://apis.data.go.kr/1384000/findFcltService/getFindFcltList',
  police: 'https://api.odcloud.kr/api/15077036/v1/uddi:6b371c66-09a5-4efd-8445-bfd53672542e',
  station: 'https://api.odcloud.kr/api/15124966/v1/uddi:345a2432-5fee-4c49-a353-80b62496a43b',
} as const;

export function parseLookup(args: string): Selection | null {
  if (args.length > 512) return null;
  try {
    const value: unknown = JSON.parse(args);
    if (!isRecord(value) || Object.keys(value).length !== 3 || typeof value.subject !== 'string' || !Object.hasOwn(subjects, value.subject)) return null;
    const subject = value.subject as Subject;
    const region = parseRegion(value.province, value.district);
    if (!region && (value.province !== '' || value.district !== '')) return null;
    if (subject === 'police' && (!region || (!region.district && region.province !== '세종특별자치시'))) return null;
    return { subject, region };
  } catch {
    return null;
  }
}

export function publicText(value: unknown, max: number) {
  if (typeof value !== 'string') return undefined;
  const plain = value.replace(/[\u0000-\u001f\u007f\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!plain || /[<>]/.test(plain)) return undefined;
  return plain.length > max ? `${plain.slice(0, max)}…` : plain;
}

function officialLink(raw: string, id: string, source: WelfarePolicy['source']) {
  try {
    const url = new URL(raw);
    const type = source === 'national' ? '01' : '02';
    const ids = url.searchParams.getAll('wlfareInfoId');
    const types = url.searchParams.getAll('wlfareInfoReldBztpCd');
    if (url.protocol !== 'https:' || !['www.bokjiro.go.kr', 'bokjiro.go.kr'].includes(url.host) || url.username || url.password ||
        url.pathname !== '/ssis-tbu/twataa/wlfareInfo/moveTWAT52011M.do' || ids.length !== 1 || ids[0] !== id ||
        types.length > 1 || (types.length === 1 && types[0] !== type)) return undefined;
    const link = new URL('https://www.bokjiro.go.kr/ssis-tbu/twataa/wlfareInfo/moveTWAT52011M.do');
    link.searchParams.set('wlfareInfoId', id);
    link.searchParams.set('wlfareInfoReldBztpCd', type);
    return link.toString();
  } catch {
    return undefined;
  }
}

export async function readBounded(response: Response) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > 512_000) {
    await response.body?.cancel();
    throw new Error('Public data unavailable');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > 512_000) throw new Error('Public data limit exceeded');
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function publicClient(secret: string, signal: AbortSignal, fetchData: typeof fetch) {
  const key = /%[\da-f]{2}/i.test(secret) ? decodeURIComponent(secret) : secret;
  return async (endpoint: keyof typeof endpoints, params: Record<string, string>) => {
    const url = new URL(endpoints[endpoint]);
    url.search = new URLSearchParams({ ...params, serviceKey: key }).toString();
    return readBounded(await fetchData(url, { signal, redirect: 'manual' }));
  };
}
type Client = ReturnType<typeof publicClient>;
type SourceResult = Pick<WelfareResult, 'policies' | 'facilities'> & { incomplete: boolean };

async function findPolicies(query: Client, source: 'national' | 'local', keyword: string, region: WelfareRegion | null, age?: number) {
  const params = { pageNo: '1', numOfRows: '20', srchKeyCode: '003', searchWrd: keyword };
  const search = (filtered: Record<string, string>) => source === 'national' ? query('nationalList', { ...params, ...filtered, callTp: 'L' }) :
    query('localList', { ...params, ...filtered, ctpvNm: region!.province, ...(region!.district && { sggNm: region!.district }) });
  const general = await search({});
  const eligible = age === undefined ? null : await search({ age: String(age) }).then((xml) => parsePublicXml(xml, 'wantedList')).catch(() => null);
  const rows = [...(eligible?.children ?? []), ...parsePublicXml(general, 'wantedList').children];
  const preferred = new Set(eligible?.children.map((row) => field(row, 'servId')));
  const candidates = rows.filter((row) => row.name === 'servList').flatMap((row) => {
    if (source === 'local' && region && (!provinceNames(region.province).includes(field(row, 'ctpvNm')) ||
      (region.district && field(row, 'sggNm') && field(row, 'sggNm') !== region.district))) return [];
    const id = field(row, 'servId');
    const name = publicText(field(row, 'servNm'), 160);
    const summary = publicText(field(row, 'servDgst'), 500);
    if (!name || !/^[A-Za-z0-9_-]{1,55}$/.test(id) || (!name.includes(keyword) && !summary?.includes(keyword))) return [];
    const policy: WelfarePolicy = { source, id, name, summary, url: officialLink(field(row, 'servDtlLink'), id, source) };
    return [policy];
  }).sort((left, right) => Number(preferred.has(right.id)) - Number(preferred.has(left.id)) ||
    Number(right.name.includes(keyword)) - Number(left.name.includes(keyword)));
  const selected = candidates.filter((policy, index) => candidates.findIndex(({ id }) => id === policy.id) === index).slice(0, 2);

  let incomplete = false;
  const policies = await Promise.all(selected.map(async (policy): Promise<WelfarePolicy> => {
    try {
      const text = source === 'national' ? await query('nationalDetail', { callTp: 'D', servId: policy.id }) :
        await query('localDetail', { servId: policy.id });
      const detail = parsePublicXml(text, 'wantedDtl');
      if (field(detail, 'servId') !== policy.id) throw new Error('Policy mismatch');
      const application = source === 'local' ? field(detail, 'aplyMtdCn') || field(detail, 'aplyMtdNm') :
        detail.children.filter((child) => child.name === 'applmetList' && /^신청/.test(field(child, 'servSeDetailNm')))
          .map((child) => field(child, 'servSeDetailLink')).find((value) => value && !/^https?:/i.test(value));
      return { ...policy, eligibility: publicText(field(detail, source === 'national' ? 'tgtrDtlCn' : 'sprtTrgtCn'), 850),
        selection: publicText(field(detail, 'slctCritCn'), 850), benefit: publicText(field(detail, 'alwServCn'), 650),
        application: publicText(application, 650) };
    } catch {
      incomplete = true;
      return policy;
    }
  }));
  return { policies, facilities: [], incomplete };
}

const privateFacility = /비공개|비밀|보호시설|쉼터|피난|공동생활|거주시설|임시숙소|숙소|군관사|자택|아파트|주택|빌라/;
const familyTypes = {
  family: /가족센터|가족지원센터|건강가정지원센터/,
  multicultural: /다문화가족지원센터|건강가정.{0,2}다문화가족지원센터/,
  youth: /청소년상담복지센터/,
};

function publicAddress(value: unknown, region: WelfareRegion) {
  const fullAddress = publicText(value, 240);
  if (!fullAddress || privateFacility.test(fullAddress) || !addressInRegion(fullAddress, region)) return undefined;
  return fullAddress.match(/^(?:[가-힣]+ ){1,5}[가-힣0-9·.\-]+(?:로|길|동|리|가) \d{1,5}(?:-\d{1,5})?(?= |,|\(|$)/)?.[0];
}

async function findFamilyFacilities(query: Client, subject: keyof typeof familyTypes, regions: WelfareRegion[], limit = 3) {
  const value: unknown = JSON.parse(await query('family', {
    pageNo: '1', numOfRows: '500', type: 'json',
    fcltNm: subject === 'youth' ? '청소년상담복지센터' : '가족지원센터',
  }));
  if (!isRecord(value) || !isRecord(value.response) || !isRecord(value.response.header) ||
      !/^0+$/.test(String(value.response.header.resultCode)) || !isRecord(value.response.body)) throw new Error('Facility data error');
  const body = value.response.body;
  const rows = isRecord(body.items) ? body.items.item : body.items;
  if (!Array.isArray(rows) && !isRecord(rows) && Number(body.totalCount) !== 0) throw new Error('Facility data error');
  const facilities: WelfareFacility[] = [];
  const publicName = new RegExp(`^[가-힣0-9· .()-]{0,48}(?:${familyTypes[subject].source})$`);
  for (const row of Array.isArray(rows) ? rows : [rows]) {
    if (!isRecord(row)) continue;
    const name = publicText(row.fcltNm, 160);
    const address = regions.map((region) => publicAddress(row.lctnAddr, region)).find(Boolean);
    if (!name || !address || privateFacility.test(name) || !publicName.test(name) ||
        facilities.some((facility) => facility.name === name || facility.address === address)) continue;
    const phone = publicText(row.telno, 80)?.match(/^0\d{1,3}-\d{3,4}-\d{4}$/)?.[0];
    const lat = Number(row.lat);
    const lng = Number(row.lot);
    facilities.push({ source: 'family', name, address, phone, ...(isKoreanCoordinates(lat, lng) && { coordinates: { lat, lng } }) });
    if (facilities.length >= limit) break;
  }
  return { facilities, policies: [], incomplete: Number(body.totalCount) > 500 || (limit > 3 && facilities.length === limit) };
}

async function findPolice(query: Client, region: WelfareRegion, limit = 3, subject: NearbySubject = 'police') {
  const perPage = limit === 3 ? 20 : 50;
  const fetchPage = async (province: string, page: number) => {
    const value: unknown = JSON.parse(await query('police', { page: String(page), perPage: String(perPage), returnType: 'JSON',
      'cond[주소::LIKE]': [province, region.district].filter(Boolean).join(' ') }));
    if (!isRecord(value) || !Array.isArray(value.data)) throw new Error('Police data error');
    return { rows: value.data, count: Math.max(value.data.length, Number(value.matchCount) || 0) };
  };
  const facilities: WelfareFacility[] = [];
  let incomplete = false;
  for (const province of provinceNames(region.province)) {
    const first = await fetchPage(province, 1);
    let rows = first.rows;
    if (limit > 3 && first.count > perPage) {
      try { rows = [...rows, ...(await fetchPage(province, 2)).rows]; }
      catch { incomplete = true; }
      incomplete ||= first.count > rows.length;
    }
    for (const row of rows) {
      if (!isRecord(row) || !['지구대', '파출소'].includes(String(row['구분']))) continue;
      if ((subject === 'patrol' && row['구분'] !== '지구대') || (subject === 'substation' && row['구분'] !== '파출소')) continue;
      const name = publicText(row['관서명'], 60);
      const address = publicAddress(row['주소'], region);
      if (!name || !address || privateFacility.test(name) ||
          !/^[가-힣0-9· .()-]+$/.test(name) || facilities.some((facility) => facility.address === address)) continue;
      facilities.push({ source: 'police', name: name.endsWith(String(row['구분'])) ? name : `${name}${row['구분']}`, address });
      if (facilities.length >= limit) return { facilities, policies: [], incomplete: limit > 3 };
    }
    if (facilities.length && limit === 3) break;
  }
  return { facilities, policies: [], incomplete };
}

async function findStations(query: Client, regions: WelfareRegion[]): Promise<SourceResult> {
  let rows: unknown[];
  let incomplete: boolean;
  let referenceDate: string | undefined;
  try {
    const data: unknown = JSON.parse(await query('station', { page: '1', perPage: '500', returnType: 'JSON' }));
    if (!isRecord(data) || !Array.isArray(data.data)) throw new Error('Police station data error');
    rows = data.data;
    incomplete = Number(data.totalCount) > rows.length;
  } catch {
    rows = stationDirectory.map(([province, name, address]) => ({ '시도경찰청': province, '경찰서명칭': name, '경찰서주소': address }));
    incomplete = true;
    referenceDate = stationDirectoryDate;
  }
  const facilities: WelfareFacility[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const name = publicText(row['경찰서명칭'], 70);
    const agency = publicText(row['시도경찰청'], 40)?.replace(/(?:남부|북부)?경찰청$/, '');
    const raw = publicText(row['경찰서주소'], 240);
    const address = raw && regions.map((region) => publicAddress(raw, region) ||
      (agency && provinceNames(region.province).includes(agency) ? publicAddress(`${region.province} ${raw}`, region) : undefined)).find(Boolean);
    if (!name || !/^[가-힣0-9· .()-]+경찰서$/.test(name) || !address || privateFacility.test(name)) continue;
    facilities.push({ source: 'station', name, address, referenceDate });
  }
  return { facilities, policies: [], incomplete };
}

export async function lookupWelfare(selection: Selection | null, key: string | undefined, signal: AbortSignal, fetchData = fetch,
  situation: Situation = {}): Promise<WelfareResult> {
  const purpose = selection?.subject === 'police' ? { purpose: 'police' as const } : {};
  const unavailable: WelfareResult = { status: 'unavailable', policies: [], facilities: [], ...purpose };
  if (!key?.trim() || !selection) return unavailable;
  try {
    const { subject, region } = selection;
    const query = publicClient(key.trim(), AbortSignal.any([signal, AbortSignal.timeout(8000)]), fetchData);
    const requests: Promise<SourceResult>[] = subject === 'police' ? [findPolice(query, region!)] :
      [findPolicies(query, 'national', subjects[subject], null, situation.age)];
    if (subject !== 'police' && region) requests.push(findPolicies(query, 'local', subjects[subject], region, situation.age));
    if ((subject === 'family' || subject === 'multicultural' || subject === 'youth') && region) requests.push(findFamilyFacilities(query, subject, [region]));
    const responses = await Promise.allSettled(requests);
    const succeeded = responses.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
    const policies = succeeded.flatMap((result) => result.policies);
    const facilities = succeeded.flatMap((result) => result.facilities);
    const incomplete = succeeded.length < responses.length || succeeded.some((result) => result.incomplete);
    const status = policies.length || facilities.length ? (incomplete ? 'partial' : 'ok') : (incomplete ? 'unavailable' : 'empty');
    return { status, policies, facilities, ...purpose };
  } catch {
    return unavailable;
  }
}

export async function lookupNearby({ subject, regions }: NonNullable<ReturnType<typeof parseNearbyRequest>>,
  key: string | undefined, signal: AbortSignal, fetchData = fetch): Promise<WelfareResult> {
  const unavailable: WelfareResult = { status: 'unavailable', policies: [], facilities: [] };
  if (!key?.trim() && subject !== 'station') return unavailable;
  try {
    const query = key?.trim() ? publicClient(key.trim(), AbortSignal.any([signal, AbortSignal.timeout(8000)]), fetchData) :
      async () => { throw new Error('Public API unavailable'); };
    const requests = subject === 'station' ? [findStations(query, regions)] : isPoliceSubject(subject) ?
      regions.map((region) => findPolice(query, region, 100, subject)) :
      subject === 'family' || subject === 'multicultural' || subject === 'youth' ? [findFamilyFacilities(query, subject, regions, 100)] : [];
    const settled = await Promise.allSettled(requests);
    const successes = settled.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
    const facilities = [...new Map(successes.flatMap((result) => result.facilities).map((facility) => [facility.address, facility])).values()];
    const incomplete = successes.length !== settled.length || successes.some((result) => result.incomplete);
    return { status: facilities.length ? (incomplete ? 'partial' : 'ok') : (incomplete ? 'unavailable' : 'empty'), facilities, policies: [] };
  } catch {
    return unavailable;
  }
}
