import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { channelStorageKey } from '../utils/channel';

const VOICE_CHANGE = 'agy:local-speech-change';
const keyForOwner = (ownerId: string) => channelStorageKey('agy:local-speech:' + encodeURIComponent(ownerId));

function synthesizer(): SpeechSynthesis | null {
  if (typeof window === 'undefined' || typeof window.SpeechSynthesisUtterance !== 'function') return null;
  return window.speechSynthesis ?? null;
}

export function localVoiceKey(voice: SpeechSynthesisVoice): string {
  return JSON.stringify([voice.voiceURI, voice.lang, voice.name]);
}

function availableLocalVoices(synth: SpeechSynthesis | null): SpeechSynthesisVoice[] {
  try {
    const unique = new Map<string, SpeechSynthesisVoice>();
    for (const voice of synth?.getVoices() ?? []) {
      if (voice.localService === true && voice.name && voice.lang && voice.voiceURI) {
        const key = localVoiceKey(voice);
        if (!unique.has(key)) unique.set(key, voice);
      }
    }
    return [...unique.values()];
  } catch {
    return [];
  }
}

export function useLocalVoices(active = true): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    if (!active) return;
    const synth = synthesizer();
    if (!synth) return;
    const update = () => setVoices(availableLocalVoices(synth));
    synth.addEventListener('voiceschanged', update);
    update();
    return () => synth.removeEventListener('voiceschanged', update);
  }, [active]);
  return voices;
}

function readSelection(key: string | null): string {
  try { return key && typeof window !== 'undefined' ? window.localStorage.getItem(key) ?? '' : ''; }
  catch { return ''; }
}

const serverSelection = () => '';

export function useLocalVoiceSelection(ownerId?: string) {
  const key = ownerId ? keyForOwner(ownerId) : null;
  const snapshot = useCallback(() => readSelection(key), [key]);
  const subscribe = useCallback((onChange: () => void) => {
    if (!key) return () => {};
    const storage = (event: StorageEvent) => { if (event.key === null || event.key === key) onChange(); };
    const local = (event: Event) => { if ((event as CustomEvent<string>).detail === key) onChange(); };
    window.addEventListener('storage', storage);
    window.addEventListener(VOICE_CHANGE, local);
    return () => {
      window.removeEventListener('storage', storage);
      window.removeEventListener(VOICE_CHANGE, local);
    };
  }, [key]);
  const selected = useSyncExternalStore(subscribe, snapshot, serverSelection);
  const save = useCallback((id: string) => {
    if (!key || (id && !availableLocalVoices(synthesizer()).some(voice => localVoiceKey(voice) === id))) return false;
    try {
      if (id) window.localStorage.setItem(key, id);
      else window.localStorage.removeItem(key);
      window.dispatchEvent(new CustomEvent(VOICE_CHANGE, { detail: key }));
      return true;
    } catch {
      return false;
    }
  }, [key]);
  return { selected, save };
}

export function findLocalAnswerVoice(voices: readonly SpeechSynthesisVoice[], picked: string, text: string) {
  if (picked) return voices.find(voice => localVoiceKey(voice) === picked);
  // Preserve the existing language match for automatic answer reading.
  const lang = /[ぁ-んァ-ン一-龠]/.test(text) ? /^ja\b/i : /^en\b/i;
  return voices.find(voice => voice.default && lang.test(voice.lang)) ?? voices.find(voice => lang.test(voice.lang));
}

export function localVoiceSample(lang: string): string {
  switch (lang.toLowerCase().split(/[-_]/)[0]) {
    case 'ja': return 'これは、端末の読み上げ音声の試聴です。';
    case 'zh': return '这是一段本机朗读语音示例。';
    case 'ko': return '이것은 기기 읽어주기 음성 예시입니다.';
    case 'de': return 'Dies ist eine Vorschau der lokalen Vorlesestimme.';
    case 'es': return 'Esta es una muestra de la voz de lectura del dispositivo.';
    case 'fr': return 'Voici un aperçu de la voix de lecture de cet appareil.';
    case 'it': return 'Questo è un esempio della voce di lettura del dispositivo.';
    default: return 'This is a preview of the reading voice on this device.';
  }
}

type Playback = { engine: SpeechSynthesis; utterance: SpeechSynthesisUtterance };
let activePlayback: Playback | null = null;

/** No default synthesis voice is ever used. Only an explicit local voice can play. */
export function useLocalSpeechPlayback(scope: string | undefined, enabled = true) {
  const own = useRef<Playback | null>(null);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');
  const cancelOwned = useCallback(() => {
    const current = own.current;
    if (!current) return;
    own.current = null;
    current.utterance.onend = null;
    current.utterance.onerror = null;
    if (activePlayback !== current) return;
    activePlayback = null;
    try { current.engine.cancel(); } catch { /* The device can remove a synthesizer. */ }
  }, []);
  useLayoutEffect(() => {
    setPlaying(false);
    setError('');
    return cancelOwned;
  }, [scope, enabled, cancelOwned]);
  const stop = useCallback(() => { cancelOwned(); setPlaying(false); setError(''); }, [cancelOwned]);
  const play = useCallback((text: string, id: string): boolean => {
    if (!enabled || !text.trim()) return false;
    const engine = synthesizer();
    const voice = availableLocalVoices(engine).find(candidate => localVoiceKey(candidate) === id);
    if (!engine || !voice?.localService) {
      setError('利用できる端末内の音声を選んでください。');
      return false;
    }
    if (activePlayback || engine.speaking || engine.pending || engine.paused) {
      setError('ほかの読み上げが終わってからお試しください。');
      return false;
    }
    let current: Playback | undefined;
    const finish = (failed: boolean) => {
      if (!current || own.current !== current) return;
      own.current = null;
      if (activePlayback === current) activePlayback = null;
      setPlaying(false);
      if (failed) setError('端末で音声を再生できませんでした。');
    };
    try {
      // Some engines accept SSML, which may embed or load audio.
      // Always hand the local engine plain, non-executable angle brackets.
      const utterance = new window.SpeechSynthesisUtterance(text.replaceAll('<', '＜').replaceAll('>', '＞'));
      utterance.voice = voice;
      utterance.lang = voice.lang;
      if (!utterance.voice?.localService || localVoiceKey(utterance.voice) !== id) {
        setError('選んだ端末内の音声を指定できませんでした。');
        return false;
      }
      current = { engine, utterance };
      utterance.onend = () => finish(false);
      utterance.onerror = () => finish(true);
      own.current = current;
      activePlayback = current;
      setError('');
      setPlaying(true);
      engine.speak(utterance);
      return true;
    } catch {
      if (current) finish(true);
      else setError('端末で音声を再生できませんでした。');
      return false;
    }
  }, [enabled]);
  const ownsPlayback = useCallback(() => Boolean(own.current && activePlayback === own.current), []);
  return { playing, error, stop, play, ownsPlayback };
}
