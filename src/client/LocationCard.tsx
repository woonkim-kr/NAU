import { useEffect, useRef, useState, type FormEvent } from 'react';
import { districtNames, isDistrictRegion, parseRegion, provinces, type WelfareRegion } from '../shared/welfare-regions.ts';
import { isKoreanCoordinates, isPoliceSubject, policeDirectory, type Coordinates, type NearbySubject, type WelfareResult } from '../shared/welfare.ts';
import { findLocations, loadKakaoMaps, type LocationMatch } from './kakao-map.ts';
import { nearbyRegions, rankNearby, requestNearby, type RankedFacility } from './nearby-search.ts';
import { WelfareResults } from './WelfareResults.tsx';
import { WebResults, type ReadAloud } from './SupportCards.tsx';
import type { WebSearchResult } from '../shared/support.ts';

type Reference = { name: string; coordinates: Coordinates };
type Search = { result: WelfareResult & { facilities: RankedFacility[]; web?: WebSearchResult }; unlocated?: RankedFacility[];
  reference?: Reference; regions: WelfareRegion[]; total: number };
type Mode = 'address' | 'place' | 'area';

const subjects: Record<NearbySubject, string> = { police: '공개 지구대·파출소', station: '공개 경찰서', patrol: '공개 지구대', substation: '공개 파출소', family: '공개 가족지원센터',
  multicultural: '공개 다문화가족지원센터', youth: '공개 청소년상담복지센터' };

export function LocationCard({ subject, active, focusChat, readAloud }: { subject: NearbySubject; active: boolean; focusChat: () => void; readAloud?: ReadAloud }) {
  const [mode, setMode] = useState<Mode | null>(null);
  const [query, setQuery] = useState('');
  const [province, setProvince] = useState('');
  const [district, setDistrict] = useState('');
  const [matches, setMatches] = useState<LocationMatch[]>([]);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState<Search | null>(null);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => () => pending.current?.abort(), []);

  function clearWork() {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    setNotice('');
    setMatches([]);
    setQuery('');
    setSearch(null);
  }

  async function run(work: (signal: AbortSignal) => Promise<void>, error: string) {
    pending.current?.abort();
    const job = new AbortController();
    pending.current = job;
    setBusy(true);
    setNotice('');
    try { await work(job.signal); }
    catch { if (!job.signal.aborted) setNotice(error); }
    finally { if (pending.current === job) { pending.current = null; setBusy(false); } }
  }

  async function locate(reference: Reference, signal: AbortSignal) {
    const maps = await loadKakaoMaps();
    if (signal.aborted) return;
    const regions = await nearbyRegions(maps, reference.coordinates, signal);
    if (signal.aborted) return;
    if (!regions.length) { setNotice('행정구역을 확인할 수 없어요. 시·군·구 단위 검색을 이용해 주세요.'); return; }
    const result = await requestNearby(subject, regions, signal);
    const ranked = await rankNearby(maps, reference.coordinates, result.facilities, signal);
    if (signal.aborted) return;
    const located = ranked.filter((candidate) => candidate.distanceKm !== undefined);
    setSearch({ result: { ...result, facilities: located.slice(0, 10) }, unlocated: ranked.filter((candidate) => candidate.distanceKm === undefined),
      total: ranked.length, reference, regions });
  }

  function searchLocations(event: FormEvent) {
    event.preventDefault();
    if ((mode !== 'address' && mode !== 'place') || !query.trim()) return;
    const text = query.trim();
    setMatches([]);
    setSearch(null);
    void run(async (signal) => {
      const maps = await loadKakaoMaps();
      if (signal.aborted) return;
      const choices = await findLocations(maps, mode, text);
      if (signal.aborted) return;
      setMatches(choices);
      if (!choices.length) setNotice('일치하는 위치가 없어요. 검색어를 바꾸거나 시·군·구 단위로 검색해 주세요.');
    }, '카카오 위치 검색을 사용할 수 없어요. 시·군·구 단위로 검색해 주세요.');
  }

  function searchArea(event: FormEvent) {
    event.preventDefault();
    const region = parseRegion(province, district);
    if (!region || !isDistrictRegion(region)) return;
    setSearch(null);
    void run(async (signal) => {
      const result = await requestNearby(subject, [region], signal);
      if (!signal.aborted) setSearch({ result: { ...result, facilities: result.facilities.slice(0, 10) }, regions: [region], total: result.facilities.length });
    }, '지금은 기관 정보를 가져올 수 없어요. 일반 상담은 계속할 수 있어요.');
  }

  function currentLocation() {
    clearWork();
    setMode(null);
    void run(async (signal) => {
      if (!navigator.geolocation) throw new Error('Geolocation unavailable');
      const position = await new Promise<GeolocationPosition>((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject,
        { enableHighAccuracy: false, maximumAge: 0, timeout: 10_000 }));
      if (signal.aborted) return;
      const { latitude: lat, longitude: lng } = position.coords;
      if (!isKoreanCoordinates(lat, lng)) { setNotice('지원되는 국내 위치를 확인하지 못했어요. 시·군·구 단위로 검색해 주세요.'); return; }
      await locate({ name: '현재 위치', coordinates: { lat, lng } }, signal);
    }, '현재 위치를 사용할 수 없어요. 권한이 없거나 조회에 실패한 경우 주소·장소 또는 시·군·구로 검색해 주세요.');
  }

  if (hidden || (!active && !search)) return null;
  return <section className="welfare-results location-card" aria-label="주변 지원기관 위치 선택">
    <h3>{subjects[subject]} 주변 검색</h3>
    {active && <>
      <div>주소·장소 검색어와 현재 위치를 사용하면 해당 정보가 카카오에 전달됩니다. 상세 주소와 좌표는 상담 AI에 전달하지 않습니다.</div>
      <div className="card-actions">
        {(['address', 'place', 'area'] as const).map((method) => <button type="button" key={method} aria-pressed={mode === method}
          onClick={() => { clearWork(); setMode(method); }}>{({ address: '주소 검색', place: '장소명 검색', area: '시·군·구 단위 검색' })[method]}</button>)}
        <button type="button" onClick={currentLocation}>현재 위치 사용</button>
        <button type="button" onClick={() => { clearWork(); setHidden(true); focusChat(); }}>위치 제공 없이 상담 계속하기</button>
      </div>
      {(mode === 'address' || mode === 'place') && <form className="location-form" onSubmit={searchLocations}>
        <label>{mode === 'address' ? '상세 주소 (동·호수는 제외)' : '공개 장소 이름'}
          <input value={query} maxLength={120} onChange={(event) => { setQuery(event.target.value); setMatches([]); }} disabled={busy} />
        </label>
        <button type="submit" disabled={!query.trim() || busy}>위치 검색</button>
      </form>}
      {!!matches.length && <div className="location-matches">
        <div>검색 기준으로 사용할 위치를 선택해 주세요.</div>
        {matches.map((match, index) => <button type="button" key={`${match.name}:${index}`} disabled={busy}
          onClick={() => { setMatches([]); setQuery(''); void run((signal) => locate(match, signal), '위치 또는 기관을 확인하지 못했어요. 시·군·구 단위로 검색해 주세요.'); }}>
          <strong>{match.name}</strong>{match.address !== match.name && <small>{match.address}</small>}
        </button>)}
      </div>}
      {mode === 'area' && <form className="location-form" onSubmit={searchArea}>
        <label>시·도<select value={province} onChange={(event) => { setProvince(event.target.value); setDistrict(''); }} disabled={busy}>
          <option value="">선택</option>{provinces.map((name) => <option key={name}>{name}</option>)}
        </select></label>
        {province !== '세종특별자치시' && <label>시·군·구<select value={district} onChange={(event) => setDistrict(event.target.value)} disabled={!province || busy}>
          <option value="">선택</option>{districtNames(province).map((name) => <option key={name}>{name}</option>)}
        </select></label>}
        <button type="submit" disabled={!province || (!district && province !== '세종특별자치시') || busy}>기관 검색</button>
      </form>}
      {busy && <div role="status">위치 또는 공개 기관을 확인하고 있어요.</div>}
      {notice && <div role="status">{notice} {isPoliceSubject(subject) && <a href={policeDirectory} target="_blank" rel="noopener noreferrer">경찰기관 공식 검색 ↗</a>}</div>}
    </>}
    {search && <>
      {search.reference ? <>
        <div><strong>검색 기준 위치:</strong> {search.reference.name} (지도에서 반투명 마커)</div>
        <div>약 3 km 주변 지점을 확인해 찾은 시·군·구 최대 5곳의 후보를 직선거리순으로 표시합니다. 범위 밖 기관이나 좌표 미확인 기관은 거리 비교에 포함되지 않을 수 있어요.</div>
      </> : <div>시·군·구 기준 결과입니다. 기준 좌표를 공유하지 않아 거리순으로 정렬하지 않습니다.</div>}
      <div>{search.regions.map(({ province: area, district: city }) => `${area} ${city}`.trim()).join(' · ')}</div>
      {search.total > search.result.facilities.length && <div>공개기관 {search.total}곳 중 {search.result.facilities.length}곳을 {search.reference ? '거리순 결과에 ' : ''}표시합니다.</div>}
      <WelfareResults result={search.result} origin={search.reference?.coordinates} subject={subject} unlocated={search.unlocated} readAloud={readAloud} />
      {search.result.web && <WebResults result={search.result.web} readAloud={readAloud} />}
    </>}
  </section>;
}
