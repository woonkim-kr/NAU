import { emergencyServices, type EmergencyService, type WebSearchResult } from '../shared/support.ts';

export type ReadAloud = (text: string, language: string) => void;

export function EmergencyCards({ services, readAloud, showOfficial = false }: { services: readonly EmergencyService[];
  readAloud?: ReadAloud; showOfficial?: boolean }) {
  return <section className="help-list" aria-label="대한민국 긴급 도움">
    {services.map((key) => {
      const item = emergencyServices[key];
      return <div className="help-item" key={key}>
        <div><h3>{item.label} {item.number}</h3><p>{item.purpose}</p></div>
        <div className="help-links">
          <a href={`tel:${item.number}`} aria-label={`${item.label} ${item.number} 전화 연결`}>{item.number} 전화</a>
          {showOfficial && <a href={item.url} target="_blank" rel="noopener noreferrer">공식 사이트 ↗</a>}
          {readAloud && <button type="button" className="text-button" onClick={() => readAloud(`${item.label}, ${[...item.number].join(' ')}. ${item.purpose}.`, 'ko-KR')}>안내 읽기</button>}
        </div>
      </div>;
    })}
    <small>대한민국 기준입니다. 전화 연결은 신고 접수나 출동 완료를 의미하지 않습니다.</small>
  </section>;
}

export function WebResults({ result, readAloud }: { result: WebSearchResult; readAloud?: ReadAloud }) {
  return <section className="welfare-results" aria-label="공개 웹 참고 자료">
    <h3>공개 웹 참고 자료</h3>
    {result.status !== 'ok' && <p role="status">공개 웹에서 추가 정보를 확인하지 못했어요. 상담은 계속할 수 있어요.</p>}
    <ul>{result.references.map((reference) => <li key={reference.url}>
      <strong>{reference.title}</strong>
      <div>{reference.official ? '공식 도메인' : '일반 출처 (공식 확인 안 됨)'} · 조회 {reference.retrievedAt.slice(0, 10)}</div>
      <p>{reference.summary}</p>
      <div>주소: {reference.publicAddress ?? '원문에서 확인 필요'}</div>
      <div>연락처: {reference.publicPhone ?? '원문에서 확인 필요'}</div>
      <a href={reference.url} referrerPolicy="no-referrer" target="_blank" rel="noopener noreferrer">원문 출처 ↗</a>
      {readAloud && <button type="button" className="text-button" onClick={() => readAloud(`${reference.title}. ${reference.summary}`, 'ko-KR')}>자료 읽기</button>}
    </li>)}</ul>
  </section>;
}
