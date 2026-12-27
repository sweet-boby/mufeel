/**
 * 设置页：语言、音量、出题与播放偏好、以及本地存档的导入导出。
 */

import { useRef, useSyncExternalStore, type JSX } from 'react';
import type {
  BlindErrorMode,
  BlindGuidanceTier,
  FingeringEngineId,
  HandSize,
} from '@yuegan/core';
import { LANGUAGES, useLang, useT } from '../../i18n';
import type { Lang } from '../../i18n/types';
import * as Progress from '../../infrastructure/progress';
import { pianoEngine } from '../../infrastructure/audio/piano-engine';
import { midiEngine } from '../../infrastructure/midi/midi-engine';
import { TopBar } from '../components/Chrome';
import { MidiConnectControls } from '../components/MidiConnectControls';
import { go, useProgressVersion } from '../hooks';
import { UPSTREAM_URL } from '../../app/config';

export function SettingsScreen(): JSX.Element {
  const t = useT();
  const { lang, setLang } = useLang();
  useProgressVersion();
  const settings = Progress.getState().settings;
  const midiSnapshot = useSyncExternalStore(
    midiEngine.subscribeSnapshot,
    midiEngine.getSnapshot,
  );
  const fileRef = useRef<HTMLInputElement>(null);

  const row = (label: string, desc: string, control: JSX.Element): JSX.Element => (
    <div className="card setting-row">
      <div className="set-main">
        <div className="set-label">{label}</div>
        {desc !== '' ? <div className="tiny muted">{desc}</div> : null}
      </div>
      {control}
    </div>
  );

  const select = (
    value: string,
    options: readonly (readonly [string, string])[],
    onChange: (value: string) => void,
  ): JSX.Element => (
    <select className="select" value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map(([optionValue, label]) => (
        <option key={optionValue} value={optionValue}>
          {label}
        </option>
      ))}
    </select>
  );

  const toggle = (value: boolean, onChange: (next: boolean) => void): JSX.Element => (
    <button
      type="button"
      className={value ? 'toggle on' : 'toggle'}
      role="switch"
      aria-checked={value}
      onClick={() => onChange(!value)}
    >
      <span className="knob" />
    </button>
  );

  return (
    <div className="page">
      <TopBar active="settings" />
      <h1>{t('settings.title')}</h1>

      {row(
        t('settings.language'),
        t('settings.languageDesc'),
        select(
          lang,
          LANGUAGES.map((item) => [item.id, item.label] as const),
          (value) => setLang(value as Lang),
        ),
      )}

      {row(
        t('settings.volume'),
        t('settings.volumeDesc'),
        <input
          type="range"
          min="0"
          max="1"
          step="0.05"
          className="slider"
          value={settings.volume}
          onChange={(event) => {
            const volume = Number(event.target.value);
            Progress.updateSettings({ volume });
            pianoEngine.setVolume(volume);
          }}
          onPointerUp={() => {
            pianoEngine.unlock();
            if (pianoEngine.isReady()) {
              void pianoEngine.playEvents([{ midi: 60, at: 0, dur: 0.4 }]).catch(() => {});
            } else {
              void pianoEngine
                .load()
                .then(() => pianoEngine.playEvents([{ midi: 60, at: 0, dur: 0.4 }]))
                .catch(() => {});
            }
          }}
        />,
      )}

      {row(
        t('settings.freeRoam'),
        t('settings.freeRoamDesc'),
        toggle(settings.freeRoam, (value) => Progress.updateSettings({ freeRoam: value })),
      )}

      {row(
        t('settings.autoAdvance'),
        t('settings.autoAdvanceDesc'),
        toggle(settings.autoAdvance, (value) => Progress.updateSettings({ autoAdvance: value })),
      )}

      {row(
        t('settings.chordStyle'),
        t('settings.chordStyleDesc'),
        select(
          settings.chordStyle,
          [
            ['block', t('settings.chordStyle.block')],
            ['block+arp', t('settings.chordStyle.blockArp')],
            ['arp', t('settings.chordStyle.arp')],
          ],
          (value) =>
            Progress.updateSettings({ chordStyle: value as 'block' | 'block+arp' | 'arp' }),
        ),
      )}

      {row(
        t('settings.degreeLabels'),
        t('settings.degreeLabelsDesc'),
        select(
          settings.degreeLabels,
          [
            ['solfege', t('settings.degreeLabels.solfege')],
            ['number', t('settings.degreeLabels.number')],
          ],
          (value) => Progress.updateSettings({ degreeLabels: value as 'solfege' | 'number' }),
        ),
      )}

      {row(
        t('settings.melodyTempo'),
        t('settings.melodyTempoDesc'),
        select(
          String(settings.melodyTempo),
          [
            ['0.7', t('settings.melodyTempo.relaxed')],
            ['0.55', t('settings.melodyTempo.medium')],
            ['0.42', t('settings.melodyTempo.brisk')],
          ],
          (value) => Progress.updateSettings({ melodyTempo: Number(value) }),
        ),
      )}

      <h2>{t('settings.midiSection')}</h2>

      {row(
        t('settings.midiDevice'),
        t('settings.midiDeviceDesc'),
        <div className="midi-controls">
          <MidiConnectControls />
          {midiSnapshot.inputNames.length > 0 ? (
            <div className="tiny muted">
              {t('settings.midiInputFound')}: {midiSnapshot.inputNames.join(', ')}
            </div>
          ) : null}
          {midiSnapshot.outputNames.length > 0 ? (
            <div className="tiny muted">
              {t('settings.midiOutputFound')}: {midiSnapshot.outputNames.join(', ')}
            </div>
          ) : null}
          {midiSnapshot.error !== undefined ? (
            <div className="tiny muted">{midiSnapshot.error}</div>
          ) : null}
        </div>,
      )}

      <div className="card midi-win-guide-card" role="region" aria-label={t('midi.winGuide.title')}>
        <div className="midi-help-title">{t('midi.winGuide.title')}</div>
        <ol className="midi-help-steps">
          <li>{t('midi.winGuide.step1')}</li>
          <li>{t('midi.winGuide.step2')}</li>
          <li>{t('midi.winGuide.step3')}</li>
        </ol>
        <p className="midi-help-note">{t('midi.winGuide.dawNote')}</p>
      </div>

      {row(
        t('settings.midiSoundMode'),
        t('settings.midiSoundModeDesc'),
        select(
          settings.midiSoundMode,
          [
            ['piano-only', t('settings.midiSoundMode.pianoOnly')],
            ['web-echo', t('settings.midiSoundMode.webEcho')],
          ],
          (value) =>
            Progress.updateSettings({ midiSoundMode: value as 'piano-only' | 'web-echo' }),
        ),
      )}

      {row(
        t('settings.midiOutPlayback'),
        t('settings.midiOutPlaybackDesc'),
        toggle(settings.midiOutPlayback, (value) =>
          Progress.updateSettings({ midiOutPlayback: value }),
        ),
      )}

      {row(
        t('settings.blindAutoAccompany'),
        t('settings.blindAutoAccompanyDesc'),
        toggle(settings.blindAutoAccompany, (value) =>
          Progress.updateSettings({ blindAutoAccompany: value }),
        ),
      )}

      {row(
        t('settings.blindFingeringEngine'),
        t('settings.blindFingeringEngineDesc'),
        select(
          settings.blindFingeringEngine,
          [
            ['ergonomic-v3', t('settings.blindFingeringEngine.ergonomicV3')],
            ['classic-v2', t('settings.blindFingeringEngine.classicV2')],
            ['ackit-beam', t('settings.blindFingeringEngine.ackitBeam')],
            ['lumikey-ai', t('settings.blindFingeringEngine.lumikeyAi')],
          ],
          (value) => Progress.setBlindFingeringEngine(value as FingeringEngineId),
        ),
      )}

      {row(
        t('settings.blindHandSize'),
        t('settings.blindHandSizeDesc'),
        select(
          settings.blindHandSize,
          [
            ['small', t('settings.blindHandSize.small')],
            ['medium', t('settings.blindHandSize.medium')],
            ['large', t('settings.blindHandSize.large')],
          ],
          (value) => Progress.setBlindHandSize(value as HandSize),
        ),
      )}

      {row(
        t('settings.blindTier'),
        t('settings.blindTierDesc'),
        select(
          settings.blindTier,
          [
            ['guided', t('blindplay.tier.guided')],
            ['anchor', t('blindplay.tier.anchor')],
            ['fingering', t('blindplay.tier.fingering')],
            ['blind', t('blindplay.tier.blind')],
          ],
          (value) => Progress.updateSettings({ blindTier: value as BlindGuidanceTier }),
        ),
      )}

      {row(
        t('settings.blindL3ErrorMode'),
        t('settings.blindL3ErrorModeDesc'),
        select(
          settings.blindL3ErrorMode,
          [
            ['gate', t('blindplay.errorMode.gate')],
            ['flow', t('blindplay.errorMode.flow')],
          ],
          (value) => Progress.updateSettings({ blindL3ErrorMode: value as BlindErrorMode }),
        ),
      )}

      {row(
        t('blindplay.pedalModeLabel'),
        t(`blindplay.pedalDesc.${settings.blindPedalMode}`),
        select(
          settings.blindPedalMode,
          [
            ['smart', t('blindplay.pedalMode.smart')],
            ['phrase-first', t('blindplay.pedalMode.phrase-first')],
            ['sustain-only', t('blindplay.pedalMode.sustain-only')],
          ],
          (value) =>
            Progress.updateSettings({ blindPedalMode: value as Progress.BlindPedalMode }),
        ),
      )}

      {row(
        t('settings.handStyleLabel'),
        t('settings.handStyleDesc'),
        select(
          settings.handStyle,
          [
            ['holo', t('blindplay.tuner.style.holo')],
            ['wire', t('blindplay.tuner.style.wire')],
            ['skin', t('blindplay.tuner.style.skin')],
          ],
          (value) =>
            Progress.updateSettings({ handStyle: value as 'holo' | 'wire' | 'skin' }),
        ),
      )}

      <h2>{t('settings.data')}</h2>

      {row(
        t('settings.export'),
        t('settings.exportDesc'),
        <button
          type="button"
          className="btn"
          onClick={() => {
            const blob = new Blob([Progress.exportJSON()], { type: 'application/json' });
            const link = document.createElement('a');
            link.href = URL.createObjectURL(blob);
            link.download = `yuegan-backup-${new Date().toISOString().slice(0, 10)}.json`;
            link.click();
            URL.revokeObjectURL(link.href);
          }}
        >
          {t('settings.exportAction')}
        </button>,
      )}

      {row(
        t('settings.import'),
        t('settings.importDesc'),
        <>
          <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
            {t('settings.importAction')}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (file === undefined) return;
              try {
                Progress.importJSON(await file.text());
                window.alert(t('settings.importDone'));
                go('#/');
              } catch {
                window.alert(t('settings.importFailed'));
              }
            }}
          />
        </>,
      )}

      {row(
        t('settings.reset'),
        t('settings.resetDesc'),
        <button
          type="button"
          className="btn danger"
          onClick={() => {
            if (window.confirm(t('settings.resetConfirm'))) {
              Progress.resetAll();
              go('#/');
            }
          }}
        >
          {t('settings.resetAction')}
        </button>,
      )}

      <p className="tiny muted">
        {t('settings.upstream')}{' '}
        <a href={UPSTREAM_URL} target="_blank" rel="noopener noreferrer">
          abeage1/earpath-app
        </a>
      </p>
    </div>
  );
}
