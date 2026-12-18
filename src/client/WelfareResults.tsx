import { useEffect, useRef, useState } from 'react';
import { bokjiroSearchLink, isPoliceSubject, policeDirectory, policyRef, welfareSources, type Coordinates, type NearbySubject, type WelfareResult } from '../shared/welfare.ts';
import { facilityCoordinates, kakaoDirectionsLink, kakaoMapLink, loadKakaoMaps } from './kakao-map.ts';
import type { RankedFacility } from './nearby-search.ts';
import type { PolicyRecommendation } from '../shared/support.ts';
import type { ReadAloud } from './SupportCards.tsx';

function FacilityDetails({ facility, coordinates = facility.coordinates, nearby = false, readAloud }: {
  facility: RankedFacility; coordinates?: Coordinates; nearby?: boolean; readAloud?: ReadAloud;
}) {
  return <>
    <strong>{facility.name}</strong>
    <div>{facility.address}</div>
    {nearby && <div>{facility.distanceKm === undefined ? '직선거리 미확인' : `직선거리 ${facility.distanceKm < 1 ?
      `${Math.round(facility.distanceKm * 1000)} m` : `${facility.distanceKm.toFixed(1)} km`}`}</div>}
    <div>{facility.phone ?? '공공데이터에서 연락처를 확인할 수 없어요.'}</div>
    {facility.referenceDate && <div>{facility.referenceDate} 공개 명부 기준 · 방문 전에 공식 검색에서 최신 주소 확인</div>}
    <a href={kakaoMapLink(facility, coordinates)} target="_blank" rel="noopener noreferrer">카카오맵에서 보기</a>
    {coordinates && <>{' · '}<a href={kakaoDirectionsLink(facility, coordinates)} target="_blank" rel="noopener noreferrer">길찾기</a></>}
    {' · '}
    <a href={welfareSources[facility.source].url} target="_blank" rel="noopener noreferrer">{welfareSources[facility.source].label}</a>
    {readAloud && <div><button className="text-button" type="button" onClick={() => readAloud([facility.name, facility.address, facility.phone,
      facility.distanceKm !== undefined ? `직선거리 ${facility.distanceKm.toFixed(2)} 킬로미터` : ''].filter(Boolean).join('. '), 'ko-KR')}>기관 정보 읽기</button></div>}
  </>;
}

function FacilityMap({ facilities, origin }: { facilities: RankedFacility[]; origin?: Coordinates }) {
  const canvas = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'partial' | 'unavailable'>('loading');
  const [selected, setSelected] = useState<{ facility: RankedFacility; coordinates: Coordinates } | null>(null);

  useEffect(() => {
    let disposed = false;
    const cleanup: (() => void)[] = [];
    void (async () => {
      try {
        const maps = await loadKakaoMaps();
        if (disposed) return;
        const positions = (await Promise.all(facilities.map(async (facility) => {
          const coordinates = origin ? facility.coordinates : await facilityCoordinates(maps, facility);
          return coordinates ? [{ facility, coordinates, position: new maps.LatLng(coordinates.lat, coordinates.lng) }] : [];
        }))).flat();
        if (disposed || !canvas.current) return;
        if (!positions.length && !origin) { setStatus('unavailable'); return; }
        const originPoint = origin && new maps.LatLng(origin.lat, origin.lng);
        const map = new maps.Map(canvas.current, { center: originPoint ?? positions[0].position, level: 5 });
        const bounds = new maps.LatLngBounds();
        if (originPoint) {
          const reference = new maps.Marker({ map, position: originPoint, title: '검색 기준 위치', clickable: false, opacity: 0.55, zIndex: 2 });
          cleanup.push(() => reference.setMap(null));
          bounds.extend(originPoint);
        }
        for (const { facility, coordinates, position } of positions) {
          const marker = new maps.Marker({ map, position, title: facility.name, clickable: true });
          const select = () => setSelected({ facility, coordinates });
          maps.event.addListener(marker, 'click', select);
          cleanup.push(() => { maps.event.removeListener(marker, 'click', select); marker.setMap(null); });
          bounds.extend(position);
        }
        if (positions.length + Number(Boolean(origin)) > 1) map.setBounds(bounds);
        setStatus(positions.length === facilities.length ? 'ready' : 'partial');
      } catch {
        if (!disposed) setStatus('unavailable');
      }
    })();
    const container = canvas.current;
    return () => {
      disposed = true;
      for (const dispose of cleanup) dispose();
      container?.replaceChildren();
    };
  }, [facilities, origin]);

  return <>
    <div role="region" aria-label="공개 지원기관 위치 지도" ref={canvas} className="facility-map" hidden={status === 'unavailable'} />
    {status === 'loading' && <small role="status">지도를 불러오는 중이에요.</small>}
    {status === 'unavailable' && <small role="status">지도를 표시할 수 없어요. 위 기관 목록과 지도 링크를 이용해 주세요.</small>}
    {status === 'partial' && <small role="status">좌표를 확인한 기관만 지도에 표시했어요.</small>}
    {selected && <div className="welfare-selected" aria-live="polite">
      <FacilityDetails facility={selected.facility} coordinates={selected.coordinates} nearby={Boolean(origin)} />
    </div>}
  </>;
}

const lookupNotice = {
  partial: '일부 정보는 확인하지 못했어요. 확인된 정보만 표시합니다.',
  unavailable: '지금은 공식 복지정보를 확인할 수 없어요. 잠시 후 다시 요청하거나 공식 출처에서 직접 확인해 주세요.',
  empty: '조회한 범위에서 일치하는 공개 정보를 확인하지 못했어요.',
} as const;

const comparison = { matches: '일치하는 정보', does_not_match: '일치하지 않는 것으로 보이는 정보', unknown: '추가 확인 필요' } as const;

export function WelfareResults({ result, origin, subject, unlocated = [], recommendations = [], readAloud, language = 'ko-KR' }: {
  result: WelfareResult & { facilities: RankedFacility[] }; origin?: Coordinates; subject?: NearbySubject; unlocated?: RankedFacility[];
  recommendations?: PolicyRecommendation[]; readAloud?: ReadAloud; language?: string;
}) {
  const police = result.purpose === 'police' || (subject && isPoliceSubject(subject));
  const missing = !result.policies.length && !result.facilities.length;
  return <section className="welfare-results" aria-label="공식 지원정보 조회 결과">
    <h3>공식 지원정보 조회 결과</h3>
    {result.status !== 'ok' && <div role="status">{police && result.status !== 'partial' ? '선택한 유형의 경찰기관을 확인하지 못했어요. 위치를 다시 선택하거나 공식 검색에서 확인해 주세요.' : lookupNotice[result.status]}</div>}
    {missing && !subject && !police && <a href={bokjiroSearchLink()} target="_blank" rel="noopener noreferrer">복지로에서 직접 검색</a>}
    {police && (missing || result.status === 'partial') && <a href={policeDirectory} target="_blank" rel="noopener noreferrer">경찰기관 공식 검색 ↗</a>}
    {result.policies.length > 0 && <>
      <h4>추천 복지정책</h4>
      {!!recommendations.length && <p>AI의 조건 비교는 참고용이며 수급 자격이나 선정을 확정하지 않아요.</p>}
      <ul>{result.policies.map((policy) => {
        const recommendation = recommendations.find((item) => item.policyRef === policyRef(policy));
        return <li key={policyRef(policy)}>
        <strong>{policy.name}</strong>
        {recommendation && <div><strong>AI 추천 이유</strong> <span dir="auto">{recommendation.reason}</span></div>}
        <div><strong>공식 정책 정보</strong></div>
        <dl>
          <dt>지원 내용</dt><dd>{policy.benefit ?? policy.summary ?? '공공데이터에서 확인되지 않았어요.'}</dd>
          <dt>지원 대상</dt><dd>{policy.eligibility ?? '공공데이터에서 확인되지 않았어요.'}</dd>
          <dt>선정 기준</dt><dd>{policy.selection ?? '공공데이터에서 확인되지 않았어요.'}</dd>
          <dt>신청 방법</dt><dd>{policy.application ?? '공공데이터에서 확인되지 않았어요.'}</dd>
        </dl>
        {recommendation && <dl><dt>AI 조건 비교</dt>{recommendation.conditions.map((item) => <dd key={`${item.field}:${item.excerpt ?? ''}`}>
          {item.excerpt ?? (item.field === 'eligibility' ? '지원 대상' : '선정 기준')} · {comparison[item.assessment]}</dd>)}</dl>}
        {policy.url && <><a href={policy.url} target="_blank" rel="noopener noreferrer">복지로 정책 상세</a>{' · '}</>}
        <a href={bokjiroSearchLink(policy)} target="_blank" rel="noopener noreferrer">복지로에서 정책명 검색</a>{' · '}
        <a href={welfareSources[policy.source].url} target="_blank" rel="noopener noreferrer">데이터 출처 ({welfareSources[policy.source].label})</a>
        {readAloud && <div className="card-actions"><button type="button" onClick={() => readAloud([policy.name, policy.benefit ?? policy.summary,
          policy.eligibility, policy.selection, policy.application].filter(Boolean).join('. '), 'ko-KR')}>공식 정책 정보 읽기</button>
          {recommendation && <button type="button" onClick={() => readAloud(recommendation.reason, language)}>AI 추천 이유 읽기</button>}</div>}
      </li>;
      })}</ul>
    </>}
    {result.facilities.length > 0 && <>
      <h4>관련 공개 기관</h4>
      <ul>{result.facilities.map((facility) => <li key={`${facility.source}:${facility.address}`}>
        <FacilityDetails facility={facility} nearby={Boolean(origin)} readAloud={readAloud} />
      </li>)}</ul>
      <FacilityMap facilities={result.facilities} origin={origin} />
    </>}
    {!!unlocated.length && <details><summary>좌표 미확인 기관 {unlocated.length}곳 (거리순·지도 제외)</summary>
      <ul>{unlocated.map((facility) => <li key={`${facility.source}:${facility.address}`}><FacilityDetails facility={facility} nearby readAloud={readAloud} /></li>)}</ul>
    </details>}
  </section>;
}
