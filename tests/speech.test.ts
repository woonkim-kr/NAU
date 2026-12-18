import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpeech, type Recognition } from '../src/client/speech.ts';

function voice(lang: string): SpeechSynthesisVoice {
  return { lang, name: lang, voiceURI: lang, default: false, localService: true };
}

function playbackFixture() {
  const voices: SpeechSynthesisVoice[] = [];
  const spoken: SpeechSynthesisUtterance[] = [];
  const events: string[] = [];
  const recognition: Recognition = {
    lang: '', continuous: false, interimResults: false, onresult: null, onend: null, onerror: null,
    start() { events.push('mic-start'); }, stop() { events.push('mic-stop'); }, abort() { events.push('mic-abort'); },
  };
  const speech = createSpeech({
    createRecognition: () => recognition,
    createUtterance: (text) => ({ text, lang: '', voice: null, onend: null, onerror: null }) as SpeechSynthesisUtterance,
    synthesis: {
      getVoices: () => voices,
      speak(utterance) { spoken.push(utterance); events.push('speak'); },
      cancel() { events.push('cancel'); },
    },
  });
  return { speech, voices, spoken, events, recognition };
}

test('explicit mic input works with read-aloud off and only appends final text', () => {
  let starts = 0;
  let stops = 0;
  const recognition: Recognition = {
    lang: '', continuous: false, interimResults: false, onresult: null, onend: null, onerror: null,
    start() { starts += 1; }, stop() { stops += 1; }, abort() { assert.fail('recognition should stop normally'); },
  };
  const heard: string[] = [];
  const speech = createSpeech({ createRecognition: () => recognition });
  speech.toggle();
  speech.toggle();
  assert.equal(starts, 0);

  speech.listen('en-US', (text) => heard.push(text));
  speech.listen('ko-KR', (text) => heard.push(text));
  assert.equal(starts, 1);
  assert.equal(recognition.lang, 'en-US');
  assert.equal(speech.getSnapshot().enabled, false);
  assert.equal(speech.getSnapshot().phase, 'listening');
  recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: 'partial' } }] });
  assert.deepEqual(heard, []);

  speech.toggle();
  speech.toggle();
  assert.equal(speech.getSnapshot().phase, 'listening');
  speech.stop();
  assert.equal(stops, 1);
  recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: ' final draft ' } }] });
  recognition.onend?.();
  assert.deepEqual(heard, ['final draft']);
  assert.equal(speech.getSnapshot().phase, 'idle');
});

test('automatic reading is opt-in, reads dynamic choices, and deduplicates by reply identity', () => {
  const { speech, spoken } = playbackFixture();
  const reply = { content: 'What would help?', choices: {
    options: ['Housing', 'Income'], skipLabel: 'Skip', writeLabel: 'Write my own answer',
  } };
  speech.announce(reply, 'en-US');
  assert.equal(speech.getSnapshot().enabled, false);
  assert.equal(spoken.length, 0);

  speech.toggle();
  speech.announce(reply, 'en-US');
  speech.announce(reply, 'en-GB');
  assert.deepEqual(spoken.map(({ text }) => text), ['What would help?\nHousing\nIncome\nSkip\nWrite my own answer']);

  speech.announce({ ...reply }, 'en-US');
  assert.equal(spoken.length, 2);
});

test('empty voice lists use the browser default with lang set; retry uses the voice once loaded', () => {
  const { speech, voices, spoken } = playbackFixture();
  const reply = { content: 'こんにちは' };
  speech.toggle();
  speech.announce(reply, 'ja-JP');
  assert.equal(spoken[0].lang, 'ja-JP');
  assert.equal(spoken[0].voice, null);

  spoken[0].onerror?.({ error: 'voice-unavailable' } as SpeechSynthesisErrorEvent);
  assert.equal(speech.getSnapshot().phase, 'idle');
  assert.equal(speech.getSnapshot().replayable, true);
  assert.match(speech.getSnapshot().status, /언어.*음성.*다시 듣기/);
  const japanese = voice('ja-JP');
  voices.push(japanese);
  speech.announce(reply, 'ja-JP');
  assert.equal(spoken.length, 1);
  speech.replay();
  assert.equal(spoken[1].text, reply.content);
  assert.equal(spoken[1].voice, japanese);
});

test('new replies select the new language with exact, base-language and default fallback', () => {
  const { speech, voices, spoken } = playbackFixture();
  const korean = voice('ko-KR');
  const american = voice('en-US');
  const british = voice('en-GB');
  voices.push(korean, american, british);
  speech.toggle();
  speech.announce({ content: '안녕하세요' }, 'ko-KR');
  speech.announce({ content: 'Hello' }, 'en-GB');
  speech.announce({ content: 'Hi' }, 'en-AU');
  speech.announce({ content: 'Xin chào' }, 'vi-VN');
  assert.deepEqual(spoken.map(({ lang, voice }) => [lang, voice]), [
    ['ko-KR', korean], ['en-GB', british], ['en-AU', american], ['vi-VN', null],
  ]);
});

test('stop keeps replay available, while disabling and resetting cancel playback and clear replay', () => {
  const { speech, spoken, events } = playbackFixture();
  const reply = { content: '답변' };
  speech.toggle();
  speech.announce(reply, 'ko-KR');
  speech.stop();
  spoken[0].onerror?.({ error: 'canceled' } as SpeechSynthesisErrorEvent);
  assert.equal(speech.getSnapshot().status, '');
  assert.equal(speech.getSnapshot().replayable, true);
  speech.announce(reply, 'ko-KR');
  assert.equal(spoken.length, 1);
  speech.replay();
  speech.toggle();
  speech.replay();
  assert.equal(speech.getSnapshot().replayable, false);
  assert.equal(speech.getSnapshot().enabled, false);

  speech.toggle();
  speech.announce(reply, 'ko-KR');
  spoken[1].onend?.({} as SpeechSynthesisEvent);
  assert.equal(speech.getSnapshot().phase, 'speaking');
  speech.reset();
  assert.deepEqual(speech.getSnapshot(), { enabled: false, phase: 'idle', status: '', replayable: false });
  assert.deepEqual(events, ['speak', 'cancel', 'speak', 'cancel', 'speak', 'cancel']);
});

test('STT cancels synthesis before starting, and automatic and manual reading never interrupt STT', () => {
  const { speech, recognition, spoken, events } = playbackFixture();
  speech.toggle();
  speech.announce({ content: 'First reply' }, 'en-US');
  speech.listen('en-US', () => {});
  assert.deepEqual(events, ['speak', 'cancel', 'mic-start']);
  const newReply = { content: 'Reply received while listening' };
  speech.announce(newReply, 'en-US');
  speech.speak('Manual read', 'en-US');
  speech.replay();
  speech.stop();
  speech.announce(newReply, 'en-US');
  assert.equal(speech.getSnapshot().phase, 'listening');
  assert.deepEqual(events, ['speak', 'cancel', 'mic-start', 'mic-stop']);

  recognition.onend?.();
  speech.announce(newReply, 'en-US');
  assert.equal(spoken.length, 1);
  speech.replay();
  assert.equal(spoken[1].text, newReply.content);
});

test('browser playback restrictions and missing synthesis report a reason and keep retry available', () => {
  const { speech, spoken } = playbackFixture();
  speech.toggle();
  speech.speak('Unplayed reply', 'en-US');
  spoken[0].onerror?.({ error: 'not-allowed' } as SpeechSynthesisErrorEvent);
  assert.match(speech.getSnapshot().status, /차단.*다시 듣기/);
  speech.replay();
  assert.equal(spoken[1].text, 'Unplayed reply');

  const unsupported = createSpeech({});
  unsupported.toggle();
  unsupported.speak('답변', 'ko-KR');
  assert.match(unsupported.getSnapshot().status, /지원하지.*다시 듣기/);
  assert.equal(unsupported.getSnapshot().replayable, true);
});
