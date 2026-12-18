import { conditionKinds, type PolicyRecommendation } from '../shared/support.ts';
import type { Situation } from './situation.ts';

type Assessment = PolicyRecommendation['conditions'][number]['assessment'];

function compareClause(clause: string, confirmed: Situation): boolean | undefined {
  const ageRange = clause.match(/^(?:만\s*)?(\d{1,3})\s*세?\s*(?:~|–|-)\s*(?:만\s*)?(\d{1,3})\s*세(?:인 사람)?$/);
  if (ageRange) {
    const lower = Number(ageRange[1]);
    const upper = Number(ageRange[2]);
    return confirmed.age === undefined || lower > upper || upper > 120 ? undefined : confirmed.age >= lower && confirmed.age <= upper;
  }
  const ageLimit = clause.match(/^(?:만\s*)?(\d{1,3})\s*세\s*(이상|이하|초과|미만)(?:인 사람|인 자)?$/);
  if (ageLimit) {
    const limit = Number(ageLimit[1]);
    if (confirmed.age === undefined || limit > 120) return undefined;
    if (ageLimit[2] === '이상') return confirmed.age >= limit;
    if (ageLimit[2] === '이하') return confirmed.age <= limit;
    if (ageLimit[2] === '초과') return confirmed.age > limit;
    return confirmed.age < limit;
  }
  const household = clause.match(/^(\d{1,2})\s*인 가구$/);
  if (household && Number(household[1]) >= 1 && Number(household[1]) <= 30) {
    return confirmed.householdSize === undefined ? undefined : confirmed.householdSize === Number(household[1]);
  }
  if (/^(?:임차 가구|임차 거주자)$/.test(clause)) {
    if (confirmed.housing === 'rent') return true;
    if (confirmed.housing === 'owned') return false;
  }
  if (/^(?:본인|신청자(?: 본인)?)\s+소득(?:이 없는 (?:경우|사람|자)| 없음)$/.test(clause)) {
    if (confirmed.income === 'none') return true;
    if (confirmed.income === 'stable' || confirmed.income === 'irregular') return false;
  }
  return undefined;
}

function compareCompleteCondition(official: string, confirmed: Situation): Assessment {
  const normalized = official.normalize('NFKC').trim().replace(/\s+/g, ' ').replace(/[.。]$/, '');
  const results = normalized.split(/\s+(?:및|그리고)\s+/).map((clause) => compareClause(clause, confirmed));
  if (results.includes(undefined)) return 'unknown';
  return results.every((matches) => matches === true) ? 'matches' : 'does_not_match';
}

export function verifyPolicyConditions(conditions: PolicyRecommendation['conditions'],
  official: Partial<Record<typeof conditionKinds[number], string | undefined>>, confirmed: Situation): PolicyRecommendation['conditions'] {
  const result: PolicyRecommendation['conditions'] = [];
  for (const field of conditionKinds) {
    const source = official[field]?.trim();
    const excerpts = new Set<string>();
    for (const condition of conditions) {
      const excerpt = condition.excerpt?.trim();
      if (condition.field !== field || !excerpt || !source?.includes(excerpt) || excerpts.has(excerpt)) continue;
      excerpts.add(excerpt);
      const assessment = source === excerpt ? compareCompleteCondition(source, confirmed) : 'unknown';
      result.push({ field, excerpt, assessment });
    }
    if (!excerpts.size) result.push({ field, assessment: 'unknown' });
  }
  return result;
}
