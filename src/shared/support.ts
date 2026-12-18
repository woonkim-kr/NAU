export const emergencyServices = {
  police: { number: '112', label: '경찰 긴급신고', purpose: '범죄나 신변의 위험이 있을 때', url: 'https://www.police.go.kr/' },
  rescue: { number: '119', label: '화재·구조·구급 긴급신고', purpose: '화재, 구조 또는 응급의료가 필요할 때', url: 'https://www.nfa.go.kr/' },
} as const;
export type EmergencyService = keyof typeof emergencyServices;
export const emergencyKeys = ['police', 'rescue'] as const;

export const conditionKinds = ['eligibility', 'selection'] as const;
export type ConditionKind = typeof conditionKinds[number];
export type PolicyRecommendation = {
  policyRef: string;
  reason: string;
  conditions: { field: ConditionKind; assessment: 'matches' | 'does_not_match' | 'unknown'; excerpt?: string | null }[];
};

export type WebReference = {
  title: string;
  url: string;
  summary: string;
  official: boolean;
  retrievedAt: string;
  publicPhone?: string;
  publicAddress?: string;
};
export type WebSearchResult = { status: 'ok' | 'empty' | 'unavailable'; references: WebReference[] };

export function speechLanguage(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^[a-z]{2,3}(?:-[a-z\d]{2,8}){0,3}$/i.test(value)) return undefined;
  try { return Intl.getCanonicalLocales(value)[0]; } catch { return undefined; }
}
