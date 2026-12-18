import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { chatErrors, MAX_USER_CHARS } from '../shared/chat.ts';
import notices from './NAU_초기상담_안내문구.json';
import { requestChat } from './chat-api.ts';
import { createChatSession } from './chat-session.ts';
import { InfoDialog } from './InfoDialog.tsx';
import { LocationCard } from './LocationCard.tsx';
import { WelfareResults } from './WelfareResults.tsx';
import { EmergencyCards, WebResults } from './SupportCards.tsx';
import { emergencyKeys } from '../shared/support.ts';
import { createSpeech, replySpeechText, speechPort } from './speech.ts';

const noticeLanguages = ['ko', 'en', 'ja', 'zh-Hans', 'vi'];
const openingFallback = '안녕하세요. 지금 겪는 어려움을 편한 만큼 이야기해 주세요. 어떻게 이야기해야 할지 모르겠다면 “잘 모르겠어요”라고 답해도 괜찮아요.';
const fallbackReply = { content: openingFallback, language: 'ko-KR' };
const voiceNotice = '음성 인식은 브라우저 제공자의 외부 서비스로 전달될 수 있어요. 인식된 문장은 확인 후 직접 보냅니다.';

function LanguageNotice() {
  return <ul className="languages opening-languages" aria-label="상담 언어 안내">{notices.languageNotice.map((notice, index) =>
    <li key={notice} lang={noticeLanguages[index]}>{notice}</li>)}</ul>;
}

function fitComposer(element: HTMLTextAreaElement) {
  const scrollPosition = element.scrollTop;
  element.style.height = '0px';
  element.style.height = `${element.scrollHeight}px`;
  element.scrollTop = scrollPosition;
}

export function ChatPage() {
  const [session] = useState(() => createChatSession(requestChat));
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [speech] = useState(() => createSpeech(speechPort()));
  const voice = useSyncExternalStore(speech.subscribe, speech.getSnapshot);
  const language = state.messages.findLast((message) => message.language)?.language ?? 'ko-KR';
  const latestReply = state.messages.findLast((message) => message.role === 'assistant') ??
    (state.openingFallback ? fallbackReply : undefined);
  const readAloud = voice.enabled ? speech.speak : undefined;
  const [draft, setDraft] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const app = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const chatScroll = useRef<HTMLDivElement>(null);
  const stickToLatest = useRef(false);
  const composer = useRef<HTMLTextAreaElement>(null);
  const heroHeading = useRef<HTMLHeadingElement>(null);
  const focusHero = useRef(false);
  const correcting = state.failure?.kind === 'message';
  const busy = state.phase === 'sending' || state.queued !== null;
  const canSend = Boolean(draft.trim()) && !busy && !correcting;
  const firstAssistant = state.openingFallback ? -1 : state.messages.findIndex((message) => message.role === 'assistant');
  const listening = voice.phase === 'listening';

  useEffect(() => {
    const timer = window.setTimeout(session.start, 0);
    return () => {
      window.clearTimeout(timer);
      session.cancel();
    };
  }, [session]);

  useEffect(() => {
    window.addEventListener('pagehide', speech.reset);
    return () => { window.removeEventListener('pagehide', speech.reset); speech.reset(); };
  }, [speech]);

  useEffect(() => {
    if (latestReply) speech.announce(latestReply, latestReply.language ?? language);
  }, [speech, latestReply, language]);

  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const element = app.current;
    if (!viewport || !element) return;
    function syncViewport() {
      if (!element || !viewport) return;
      const unzoomed = viewport.scale === 1;
      element.style.setProperty('--app-height', unzoomed ? `${viewport.height}px` : '100dvh');
      element.style.setProperty('--app-top', unzoomed ? `${viewport.offsetTop}px` : '0px');
      element.classList.toggle('keyboard-open', unzoomed && window.innerHeight - viewport.height > 120);
    }
    syncViewport();
    viewport.addEventListener('resize', syncViewport);
    viewport.addEventListener('scroll', syncViewport);
    window.addEventListener('resize', syncViewport);
    return () => {
      viewport.removeEventListener('resize', syncViewport);
      viewport.removeEventListener('scroll', syncViewport);
      window.removeEventListener('resize', syncViewport);
    };
  }, []);

  useLayoutEffect(() => {
    const element = chatScroll.current;
    if (!element) return;
    if (!state.started) {
      stickToLatest.current = false;
      if (focusHero.current) {
        element.scrollTop = 0;
        heroHeading.current?.focus({ preventScroll: true });
        focusHero.current = false;
      }
      return;
    }
    stickToLatest.current = true;
    element.scrollTop = element.scrollHeight;
  }, [state.started, state.messages, state.queued, state.failure]);

  useLayoutEffect(() => {
    if (composer.current) fitComposer(composer.current);
  }, [draft]);

  useLayoutEffect(() => {
    const input = composer.current;
    const scrollArea = chatScroll.current;
    if (!input || !scrollArea) return;
    let inputWidth = input.clientWidth;
    const observer = new ResizeObserver(() => {
      if (input.clientWidth !== inputWidth) {
        fitComposer(input);
        inputWidth = input.clientWidth;
      }
      if (stickToLatest.current) scrollArea.scrollTop = scrollArea.scrollHeight;
    });
    observer.observe(input);
    observer.observe(scrollArea);
    return () => observer.disconnect();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSend && session.send(draft)) { speech.cancelInput(); setDraft(''); }
  }

  function onComposerKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  function editMessage() {
    const text = session.editFailedMessage();
    if (text !== null) setDraft(text);
    composer.current?.focus({ preventScroll: true });
  }

  function focusComposer() {
    composer.current?.focus({ preventScroll: true });
  }

  function toggleMicrophone() {
    if (listening) { speech.stop(); return; }
    speech.listen(language, (heard) => {
      setDraft((previous) => `${previous}${previous ? ' ' : ''}${heard}`.slice(0, MAX_USER_CHARS));
      focusComposer();
    });
  }

  function toggleReading() {
    speech.toggle();
    if (latestReply) speech.announce(latestReply, latestReply.language ?? language);
  }

  function reset() {
    speech.reset();
    setDraft('');
    focusHero.current = true;
    session.reset();
  }

  function openDialog(event: MouseEvent<HTMLButtonElement>) {
    returnFocus.current = event.currentTarget;
    setDialogOpen(true);
  }

  function quickExit() {
    speech.reset();
    session.clear();
    setDraft('');
    window.location.replace('https://www.google.com/');
  }

  return (
    <div ref={app} className={`app ${state.started ? 'has-conversation' : ''}`}>
      <header className="site-header">
        <div className="header-inner">
          <div className="brand" aria-label="NA:U 초기 상담"><span className="brand-mark" aria-hidden="true">NA<span>:</span>U</span><span className="brand-name">NA:U <small>초기 상담</small></span></div>
          <nav className="header-actions" aria-label="상담 메뉴">
            <button type="button" className="header-link help-trigger" onClick={openDialog}>공식 도움</button>
            <button type="button" className="exit-button" onClick={quickExit} title="대화를 지우고 Google로 이동합니다">빠른 종료 <span aria-hidden="true">↗</span></button>
          </nav>
        </div>
      </header>

      <main className="main-content" id="main-content">
        <section className="chat" aria-labelledby="chat-heading">
          <div ref={chatScroll} className="chat-scroll" onScroll={(event) => {
            const element = event.currentTarget;
            stickToLatest.current = element.scrollHeight - element.clientHeight - element.scrollTop < 24;
          }}>
          {!state.started ? <div className="hero">
            <div className="eyebrow"><span aria-hidden="true" /> 당신의 이야기를 듣는 곳</div>
            <h1 ref={heroHeading} id="chat-heading" tabIndex={-1}>어떤 이야기를<br className="hero-break" /> 나누고 싶으신가요<span className="heading-dot">?</span></h1>
            <p>지금 겪는 어려움을 편한 만큼 이야기해 주세요.<br className="desktop-break" /> NA:U가 함께 차근차근 살펴볼게요.</p>
          </div> : <h1 id="chat-heading" className="sr-only">NA:U 상담</h1>}

          <div className="conversation" aria-label="상담 내용">
            <div className="message-log" role="log" aria-label="상담 메시지" aria-relevant="additions text">
              {state.openingFallback && <div className="message assistant">
                <span className="speaker">NA:U AI</span>
                <div className="message-bubble"><p lang="ko">{openingFallback}</p><LanguageNotice /></div>
                {readAloud && <button type="button" className="text-button" onClick={() => readAloud(openingFallback, 'ko-KR')}>안내 읽기</button>}
              </div>}
              {state.messages.map((message, index) => (
                <div className={`message ${message.role}`} key={index}>
                  <span className="speaker">{message.role === 'user' ? '나' : 'NA:U AI'}</span>
                  <div className="message-bubble">
                    <p dir="auto" lang={message.language}>{message.content}</p>
                    {index === firstAssistant && <LanguageNotice />}
                  </div>
                  {message.role === 'assistant' && readAloud && <button type="button" className="text-button" onClick={() => readAloud(
                    replySpeechText(message), message.language ?? language)}>답변{message.choices ? '과 선택지' : ''} 읽기</button>}
                  {!!message.emergency?.length && <EmergencyCards services={message.emergency} readAloud={readAloud} />}
                  {message.choices && <div className="card-actions choice-actions" dir="auto">
                    {message.choices.options.map((option) => <button type="button" key={option}
                      disabled={state.phase !== 'ready' || index !== state.messages.length - 1}
                      onClick={() => { if (session.choose(message, option)) speech.cancelInput(); }}>{option}</button>)}
                    <button type="button" disabled={state.phase !== 'ready' || index !== state.messages.length - 1}
                      onClick={() => { if (session.choose(message, null)) speech.cancelInput(); }}>{message.choices.skipLabel ?? '답변하고 싶지 않아요'}</button>
                    <button type="button" onClick={focusComposer}>{message.choices.writeLabel ?? '직접 이야기할게요'}</button>
                  </div>}
                  {message.nearby && <LocationCard subject={message.nearby} active={index === state.messages.length - 1} focusChat={focusComposer} readAloud={readAloud} />}
                  {message.role === 'assistant' && message.welfare && <WelfareResults result={message.welfare} recommendations={message.recommendations}
                    readAloud={readAloud} language={message.language ?? language} />}
                  {message.web && <WebResults result={message.web} readAloud={readAloud} />}
                </div>
              ))}
              {state.queued !== null && <div className="message user"><span className="speaker">나 · 전송 대기</span><div className="message-bubble"><p dir="auto">{state.queued}</p></div></div>}
            </div>
            {state.phase !== 'ready' && (
              <p className="chat-status" role="status"><span className="status-dot" aria-hidden="true" />
                {state.phase === 'sending' ? 'NA:U가 답변을 작성하고 있어요.' : state.queued
                  ? '첫 질문을 준비하고 있어요. 입력한 메시지는 이어서 전송돼요.'
                  : 'NA:U가 첫 질문을 준비하고 있어요.'}
              </p>
            )}
            {state.failure && (
              <div className="error-panel">
                <p role="alert"><strong>답변을 불러오지 못했어요.</strong> {chatErrors[state.failure.code]}</p>
                <div className="error-actions">
                  <button className="secondary" type="button" onClick={session.retry}>다시 시도</button>
                  {correcting && <button className="secondary" type="button" onClick={editMessage}>다시 작성</button>}
                </div>
              </div>
            )}
          </div>
          </div>

          <div className="input-area">
            <form className="composer" onSubmit={submit}>
              <label className="sr-only" htmlFor="message">상담 메시지</label>
              <textarea id="message" ref={composer} dir="auto" rows={2} maxLength={MAX_USER_CHARS}
                placeholder="어떤 일이 있었는지 자유롭게 적어 주세요" value={draft} readOnly={correcting}
                onChange={(event) => setDraft(event.currentTarget.value)} onKeyDown={onComposerKey} />
              <div className="composer-bottom">
                <div className="composer-tools">
                  <button type="button" className="mic-button" disabled={correcting && !listening}
                    aria-label="음성 입력" aria-pressed={listening} aria-describedby="voice-notice"
                    title={listening ? '음성 입력 중지' : `음성 입력 시작 · ${voiceNotice}`} onClick={toggleMicrophone}>
                    {listening ? <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1" /></svg>
                      : <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11v1a7 7 0 0 0 14 0v-1m-7 8v3m-3 0h6" /></svg>}
                  </button>
                  <span id="voice-notice" className="sr-only">{voiceNotice}</span>
                  <span className="counter" aria-label={`${draft.length}자, 최대 ${MAX_USER_CHARS}자`}>{draft.length.toLocaleString()} / {MAX_USER_CHARS.toLocaleString()}</span>
                </div>
                <button className="primary send-button" type="submit" disabled={!canSend}>
                  <span>보내기</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6" /></svg>
                </button>
              </div>
            </form>
            <p className="voice-status" role="status">{voice.status}</p>
            <div className="under-composer">
              <div className="voice-tools">
                <button type="button" className="text-button" aria-pressed={voice.enabled} onClick={toggleReading}>답변 읽기 {voice.enabled ? '켜짐' : '꺼짐'}</button>
                {voice.enabled && <>
                  <button type="button" className="text-button" onClick={speech.replay} disabled={!voice.replayable || listening}>다시 듣기</button>
                  <button type="button" className="text-button" onClick={speech.stop} disabled={voice.phase !== 'speaking'}>재생 중단</button>
                </>}
              </div>
              {(state.started || state.messages.length > 0 || state.failure !== null) && <button type="button" className="text-button new-chat" onClick={reset}>새 상담 시작</button>}
            </div>
            <p className="footnote">AI의 답변은 부정확할 수 있으며, 전문 상담·긴급 대응 기관을 대체하지 않습니다.</p>
          </div>
        </section>
        <div className="bottom-help"><span>지금 바로 도움이 필요하신가요?</span><button type="button" className="text-button" onClick={openDialog}>공식 도움 살펴보기 <span aria-hidden="true">↗</span></button></div>
      </main>

      <InfoDialog open={dialogOpen} title="공식 도움 안내" returnFocus={returnFocus} onClose={() => setDialogOpen(false)} onExit={quickExit}>
          <p className="dialog-intro">상담을 시작하지 않아도 공식 기관에 바로 연락할 수 있어요.</p>
          <div className="help-list">
            <div className="help-item"><div><h3>보건복지상담센터 129</h3><p>생활·복지 및 긴급복지 상담</p></div><div className="help-links"><a href="tel:129">129 전화</a><a href="https://www.129.go.kr/" target="_blank" rel="noopener noreferrer">공식 사이트 ↗</a></div></div>
            <EmergencyCards services={emergencyKeys} readAloud={readAloud} showOfficial />
          </div>
          <p className="dialog-note">위 번호는 대한민국 기준입니다. 다른 나라에 있다면 현지 긴급기관에 연락해 주세요.</p>
          <h3>이용 안내</h3><p>편안하고 안전하게 이야기할 수 있도록 확인해 주세요.</p>
          <p>{notices.serviceNotice}</p><p>{voiceNotice}</p>
          <p className="dialog-note">빠른 종료를 누르면 현재 대화를 지우고 Google로 이동합니다. 브라우저 방문 기록은 지워지지 않을 수 있습니다.</p>
      </InfoDialog>
    </div>
  );
}
