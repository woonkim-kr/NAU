import { isRecord } from '../shared/chat.ts';
import { isDistrictRegion, normalizeRegion, type WelfareRegion } from '../shared/welfare-regions.ts';
import type { Coordinates, NearbySubject, WelfareFacility, WelfareResult } from '../shared/welfare.ts';
import type { WebSearchResult } from '../shared/support.ts';
import { facilityCoordinates, reverseRegions, type Maps } from './kakao-map.ts';

export type RankedFacility = WelfareFacility & { distanceKm?: number };
const radians = (degrees: number) => degrees * Math.PI / 180;

export function straightLineKm(from: Coordinates, to: Coordinates) {
  const arc = Math.sin(radians(to.lat - from.lat) / 2) ** 2 +
    Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(radians(to.lng - from.lng) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, arc)));
}

export async function nearbyRegions(maps: Maps, origin: Coordinates, signal: AbortSignal) {
  async function check(point: Coordinates) {
    const matches = await reverseRegions(maps, point);
    for (const match of [...matches.filter((item) => item.region_type === 'H'), ...matches.filter((item) => item.region_type === 'B')]) {
      if (typeof match.region_1depth_name !== 'string' || typeof match.region_2depth_name !== 'string') continue;
      const region = normalizeRegion(match.region_1depth_name, match.region_2depth_name);
      if (region && isDistrictRegion(region)) return region;
    }
    return null;
  }
  const central = await check(origin);
  if (!central || signal.aborted) return [];
  const probes = Array.from({ length: 8 }, (_, index) => {
    const angle = index * Math.PI / 4;
    return { lat: origin.lat + Math.sin(angle) * 3 / 111, lng: origin.lng + Math.cos(angle) * 3 / (111 * Math.cos(radians(origin.lat))) };
  });
  const around = await Promise.all(probes.map(check));
  if (signal.aborted) return [];
  return [...new Map([central, ...around].flatMap((region) => region ? [[`${region.province} ${region.district}`, region] as const] : [])).values()].slice(0, 5);
}

export async function requestNearby(subject: NearbySubject, regions: WelfareRegion[], signal: AbortSignal): Promise<WelfareResult & { web?: WebSearchResult }> {
  const response = await fetch('/api/nearby', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subject, regions: regions.map(({ province, district }) => ({ province, district })) }), signal,
  });
  if (!response.ok) throw new Error('Nearby lookup unavailable');
  const data: unknown = await response.json();
  if (!isRecord(data) || !Array.isArray(data.facilities) || !['ok', 'partial', 'empty', 'unavailable'].includes(String(data.status))) {
    throw new Error('Unexpected nearby result');
  }
  return { status: data.status as WelfareResult['status'], facilities: data.facilities, policies: [],
    web: isRecord(data.web) && Array.isArray(data.web.references) ? data.web as WebSearchResult : undefined };
}

export async function rankNearby(maps: Maps, origin: Coordinates, facilities: WelfareFacility[], signal: AbortSignal): Promise<RankedFacility[]> {
  const limit = AbortSignal.timeout(18_000);
  const ranked: RankedFacility[] = [];
  for (let offset = 0; offset < facilities.length; offset += 8) {
    if (signal.aborted) break;
    const batch = facilities.slice(offset, offset + 8);
    ranked.push(...await Promise.all(batch.map(async (facility) => {
      const coordinates = limit.aborted && !facility.coordinates ? null : await facilityCoordinates(maps, facility);
      return coordinates ? { ...facility, coordinates, distanceKm: straightLineKm(origin, coordinates) } : facility;
    })));
  }
  return ranked.sort((left, right) => (left.distanceKm ?? Infinity) - (right.distanceKm ?? Infinity));
}
