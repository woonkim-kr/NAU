export const welfareSources = {
  national: { label: '한국사회보장정보원 · 중앙부처 복지서비스', url: 'https://www.data.go.kr/data/15090532/openapi.do' },
  local: { label: '한국사회보장정보원 · 지자체 복지서비스', url: 'https://www.data.go.kr/data/15108347/openapi.do' },
  family: { label: '성평등가족부 · 시설찾기 정보', url: 'https://www.data.go.kr/data/15166972/openapi.do' },
  police: { label: '경찰청 · 전국 지구대·파출소 주소 현황', url: 'https://www.data.go.kr/data/15077036/fileData.do' },
  station: { label: '경찰청 · 전국 경찰서 명칭 및 주소', url: 'https://www.data.go.kr/data/15124966/fileData.do' },
} as const;

export type WelfareSource = keyof typeof welfareSources;
export const nearbySubjects = ['police', 'station', 'patrol', 'substation', 'family', 'multicultural', 'youth'] as const;
export type NearbySubject = typeof nearbySubjects[number];
export type PoliceSubject = Extract<NearbySubject, 'police' | 'station' | 'patrol' | 'substation'>;
export const policeDirectory = 'https://minwon24.police.go.kr/custServiceCenter/polGvmnfcList.do';
export function isPoliceSubject(subject: NearbySubject): subject is PoliceSubject {
  return subject === 'police' || subject === 'station' || subject === 'patrol' || subject === 'substation';
}

export function isNearbySubject(value: unknown): value is NearbySubject {
  return nearbySubjects.some((subject) => subject === value);
}

export type Coordinates = { lat: number; lng: number };
export type WelfarePolicy = {
  source: 'national' | 'local';
  id: string;
  name: string;
  summary?: string;
  eligibility?: string;
  selection?: string;
  benefit?: string;
  application?: string;
  url?: string;
};

export function bokjiroSearchLink(policy?: Pick<WelfarePolicy, 'source' | 'name'>): string {
  const url = new URL('https://www.bokjiro.go.kr/ssis-tbu/twataa/wlfareInfo/moveTWAT52005M.do');
  if (policy) {
    url.searchParams.set('page', '1');
    url.searchParams.set('searchTerm', policy.name);
    url.searchParams.set('tabId', policy.source === 'national' ? '1' : '2');
  }
  return url.toString();
}
export type WelfareFacility = {
  source: 'family' | 'police' | 'station';
  name: string;
  address: string;
  phone?: string;
  referenceDate?: string;
  coordinates?: Coordinates;
};

export function policyRef(policy: WelfarePolicy) { return `${policy.source}:${policy.id}`; }
export type WelfareResult = {
  status: 'ok' | 'partial' | 'empty' | 'unavailable';
  policies: WelfarePolicy[];
  facilities: WelfareFacility[];
  purpose?: 'police';
};

export function isKoreanCoordinates(lat: unknown, lng: unknown): boolean {
  return typeof lat === 'number' && typeof lng === 'number' && lat >= 32 && lat <= 39.5 && lng >= 124 && lng <= 132;
}
