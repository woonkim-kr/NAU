import type { ChoiceCard } from '../shared/chat.ts';

type RecognitionResult = { readonly isFinal: boolean; readonly [index: number]: { transcript: string } };
export type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { resultIndex: number; results: ArrayLike<RecognitionResult> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};
type SpeechPort = {
  createRecognition?: () => Recognition;
  createUtterance?: (text: string) => SpeechSynthesisUtterance;
  synthesis?: Pick<SpeechSynthesis, 'getVoices' | 'speak' | 'cancel'>;
};
type SpeechState = { enabled: boolean; phase: 'idle' | 'listening' | 'speaking'; status: string; replayable: boolean };
type ReadableReply = { content: string; choices?: ChoiceCard };

export function replySpeechText({ content, choices }: ReadableReply) {
  return choices ? [content, ...choices.options, choices.skipLabel ?? '답변하고 싶지 않아요',
    choices.writeLabel ?? '직접 이야기할게요'].join('\n') : content;
}

function playbackError(error?: SpeechSynthesisErrorCode) {
  switch (error) {
    case 'not-allowed': return '브라우저가 음성 재생을 차단했어요.';
    case 'language-unavailable':
    case 'voice-unavailable': return '이 언어에 사용할 수 있는 음성을 찾지 못했어요.';
    case 'audio-busy':
    case 'audio-hardware': return '오디오 출력 장치를 사용할 수 없어요.';
    case 'network': return '음성 서비스에 연결할 수 없어요.';
    case 'synthesis-unavailable':
    case 'synthesis-failed': return '브라우저의 음성 합성 서비스에서 오류가 났어요.';
    case 'text-too-long': return '답변이 브라우저가 읽을 수 있는 길이를 초과했어요.';
    case 'canceled':
    case 'interrupted': return '음성 재생이 중단됐어요.';
    default: return '브라우저에서 음성 재생을 시작하거나 완료하지 못했어요.';
  }
}

export function speechPort(): SpeechPort {
  if (typeof window === 'undefined') return {};
  const browser = window as Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  const RecognitionApi = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
  return { createRecognition: RecognitionApi && (() => new RecognitionApi()),
    createUtterance: typeof SpeechSynthesisUtterance === 'function' ? (text) => new SpeechSynthesisUtterance(text) : undefined,
    synthesis: browser.speechSynthesis };
}

export function selectVoice(voices: SpeechSynthesisVoice[], language: string) {
  const tag = language.toLowerCase();
  return voices.find((voice) => voice.lang.toLowerCase() === tag) ??
    voices.find((voice) => voice.lang.toLowerCase().split(/[-_]/)[0] === tag.split('-')[0]);
}

export function createSpeech(port: SpeechPort) {
  let state: SpeechState = { enabled: false, phase: 'idle', status: '', replayable: false };
  let recognition: Recognition | undefined;
  let utterance: SpeechSynthesisUtterance | undefined;
  let last: { text: string; language: string } | undefined;
  let lastAnnounced: ReadableReply | undefined;
  const listeners = new Set<() => void>();
  function update(change: Partial<SpeechState>) {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  }
  function cancel() {
    const active = recognition;
    recognition = undefined;
    try { active?.abort(); } catch { /* browser no longer active */ }
    if (utterance) { utterance = undefined; port.synthesis?.cancel(); }
  }
  function stop() {
    if (recognition) {
      try { recognition.stop(); } catch { cancel(); update({ phase: 'idle', status: '' }); }
    } else { cancel(); update({ phase: 'idle', status: '' }); }
  }
  function reset() {
    cancel();
    last = undefined;
    lastAnnounced = undefined;
    update({ enabled: false, phase: 'idle', status: '', replayable: false });
  }
  function listen(language: string, append: (text: string) => void) {
    if (state.phase === 'listening') return;
    cancel();
    if (!port.createRecognition) { update({ phase: 'idle', status: '이 브라우저는 음성 입력을 지원하지 않아요. 텍스트를 입력해 주세요.' }); return; }
    let active: Recognition;
    try { active = port.createRecognition(); } catch {
      update({ phase: 'idle', status: '음성 입력을 시작할 수 없어요. 텍스트 상담은 계속할 수 있어요.' }); return;
    }
    recognition = active;
    active.lang = language;
    active.interimResults = false;
    active.continuous = false;
    active.onresult = (event) => {
      if (recognition !== active) return;
      const segments: string[] = [];
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const find = event.results[index];
        if (find.isFinal && find[0]?.transcript) segments.push(find[0].transcript.trim());
      }
      if (segments.length) append(segments.join(' '));
    };
    active.onerror = (event) => {
      if (recognition !== active) return;
      recognition = undefined;
      update({ phase: 'idle', status: ['not-allowed', 'service-not-allowed'].includes(event.error) ?
        '마이크 권한이 없어 음성을 입력할 수 없어요. 텍스트 상담은 계속할 수 있어요.' : '음성을 인식하지 못했어요. 다시 시도하거나 텍스트로 입력해 주세요.' });
    };
    active.onend = () => {
      if (recognition !== active) return;
      recognition = undefined;
      update({ phase: 'idle', status: '인식된 내용은 입력창에서 확인하고 직접 보낼 수 있어요.' });
    };
    try {
      update({ phase: 'listening', status: '음성을 인식하고 있어요.' });
      active.start();
    } catch { active.onerror?.({ error: 'not-allowed' }); }
  }
  function speak(text: string, language: string) {
    if (!state.enabled || !text.trim()) return;
    if (recognition) {
      update({ status: '음성 인식 중이에요. 인식이 끝난 뒤 읽기 버튼을 눌러 주세요.' });
      return;
    }
    cancel();
    last = { text, language };
    const fail = (reason: string) => {
      utterance = undefined;
      update({ phase: 'idle', status: `${reason} ‘다시 듣기’로 재시도할 수 있어요.`, replayable: true });
    };
    if (!port.createUtterance || !port.synthesis) {
      fail('이 브라우저는 음성 읽기를 지원하지 않아요.');
      return;
    }
    try {
      const active = port.createUtterance(text);
      active.lang = language;
      const voice = selectVoice(port.synthesis.getVoices(), language);
      if (voice) active.voice = voice;
      utterance = active;
      active.onend = () => {
        if (utterance !== active) return;
        utterance = undefined;
        update({ phase: 'idle', status: '' });
      };
      active.onerror = (event) => {
        if (utterance === active) fail(playbackError(event.error));
      };
      update({ phase: 'speaking', status: '음성을 재생하고 있어요.', replayable: true });
      port.synthesis.speak(active);
    } catch { fail(playbackError()); }
  }
  function announce(reply: ReadableReply, language: string) {
    if (!state.enabled || reply === lastAnnounced) return;
    lastAnnounced = reply;
    const text = replySpeechText(reply);
    if (recognition) {
      last = { text, language };
      update({ replayable: true });
      return;
    }
    speak(text, language);
  }
  return { getSnapshot: () => state, subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    toggle() {
      if (!state.enabled) { update({ enabled: true }); return; }
      last = undefined;
      lastAnnounced = undefined;
      if (utterance) stop();
      update({ enabled: false, replayable: false, ...(recognition ? {} : { status: '' }) });
    }, reset, stop, listen, speak, announce,
    cancelInput() { if (recognition) { cancel(); update({ phase: 'idle', status: '' }); } },
    replay() { if (last) speak(last.text, last.language); } };
}
