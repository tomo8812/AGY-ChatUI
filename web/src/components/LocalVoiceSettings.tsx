import { useId, useState } from 'react';
import {
  localVoiceKey, localVoiceSample, useLocalSpeechPlayback, useLocalVoices, useLocalVoiceSelection,
} from '../hooks/useLocalSpeech';
import './local-voice-settings.css';

export function LocalVoiceSettings({ ownerId, active }: { ownerId: string; active: boolean }) {
  const id = useId();
  const voices = useLocalVoices(active);
  const { selected, save } = useLocalVoiceSelection(ownerId);
  const { playing, error, stop, play } = useLocalSpeechPlayback(ownerId, active);
  const [storageError, setStorageError] = useState(false);
  const voice = selected
    ? voices.find(item => localVoiceKey(item) === selected)
    : voices.find(item => /^ja\b/i.test(item.lang)) ?? voices.find(item => item.default) ?? voices[0];

  return <section className="settings-section local-voice-settings" aria-label="端末の読み上げ">
    <h4>端末の読み上げ</h4>
    <p id={id + '-help'} className="muted-sm">端末で使える音声のみ表示します。選択はこのブラウザーに保存されます。</p>
    <div className="local-voice-controls">
      <label className="local-voice-field">
        <span>読み上げの音声</span>
        <select value={selected} aria-describedby={id + '-help'} disabled={playing || (!voices.length && !selected)}
          onChange={event => setStorageError(!save(event.currentTarget.value))}>
          <option value="">自動（本文の言語に合わせる）</option>
          {selected && !voice && <option value={selected} disabled>保存した音声を利用できません</option>}
          {voices.map(item => <option key={localVoiceKey(item)} value={localVoiceKey(item)}>
            {item.name} ({item.lang})
          </option>)}
        </select>
      </label>
      <button className="btn btn-secondary" type="button" disabled={!voice && !playing}
        onClick={() => {
          setStorageError(false);
          if (playing) stop();
          else if (voice) play(localVoiceSample(voice.lang), localVoiceKey(voice));
        }}>{playing ? '試聴を停止' : '音声を試聴'}</button>
    </div>
    {!voices.length && <p className="muted-sm">利用できる端末内の音声がありません。</p>}
    {storageError && <p className="error-box" role="alert">このブラウザーに音声の選択を保存できませんでした。</p>}
    {error && <p className="error-box" role="alert">{error}</p>}
  </section>;
}
