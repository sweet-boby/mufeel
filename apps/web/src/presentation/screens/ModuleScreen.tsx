/**
 * 模块页：一关一关的阶梯，带进度圆环、筹码与解锁状态。
 */

import { useRef, useState, useSyncExternalStore, type ChangeEvent, type JSX } from 'react';
import { moduleById, type LevelDef } from '../../course/curriculum';
import {
  BLIND_PIECES,
  CHORDS,
  DEGREES,
  INTERVALS,
  TEXT_NOTATION_PRESETS,
  type MidiInspection,
  type TextNotationFormat,
  type TextNotationPresetDef,
} from '@yuegan/core';
import { scaleNameKey, INTERVAL_NAME_KEYS, SCALE_NAME_KEYS } from '../../i18n/domain-labels';
import { useT } from '../../i18n';
import {
  getCustomMidiSnapshot,
  importCustomMidiFile,
  importSongPackJson,
  importTextNotation,
  inspectCustomMidiBuffer,
  removeCustomMidiPiece,
  sampleSongPackJson,
  serializeEntryToSongPackJson,
  subscribeCustomMidi,
} from '../../infrastructure/midi/custom-midi-store';
import * as Progress from '../../infrastructure/progress';
import { Ring, TopBar, formatPct, moduleColor } from '../components/Chrome';
import { go, useProgressVersion } from '../hooks';

type PendingTrackRole = 'rh' | 'lh' | 'ignore';

interface PendingMidiDraft {
  readonly fileName: string;
  readonly buffer: ArrayBuffer;
  readonly inspection: MidiInspection;
  readonly roles: Record<number, PendingTrackRole>;
  readonly richChords: boolean;
}

export function ModuleScreen({ moduleId }: { moduleId: string }): JSX.Element {
  const t = useT();
  useProgressVersion();
  const customMidiList = useSyncExternalStore(subscribeCustomMidi, getCustomMidiSnapshot);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [pendingMidi, setPendingMidi] = useState<PendingMidiDraft | null>(null);
  const [notationOpen, setNotationOpen] = useState(false);
  const [notationTitle, setNotationTitle] = useState('');
  const [notationFormat, setNotationFormat] = useState<TextNotationFormat>('auto');
  const formatPresetNotation = (preset: TextNotationPresetDef): string => {
    if (preset.id === 'songbie') {
      return preset.notation
        .replace('[P1]', `[${t('module.blindplay.notationPreset.songbie.p1')}]`)
        .replace('[P2]', `[${t('module.blindplay.notationPreset.songbie.p2')}]`)
        .replace('[P3]', `[${t('module.blindplay.notationPreset.songbie.p3')}]`)
        .replace('[P4]', `[${t('module.blindplay.notationPreset.songbie.p4')}]`);
    }
    if (preset.id === 'canghai') {
      return preset.notation
        .replace('[P1]', `[${t('module.blindplay.notationPreset.canghai.p1')}]`)
        .replace('[P2]', `[${t('module.blindplay.notationPreset.canghai.p2')}]`)
        .replace('[P3]', `[${t('module.blindplay.notationPreset.canghai.p3')}]`);
    }
    return preset.notation;
  };

  const [notationText, setNotationText] = useState(
    () => (TEXT_NOTATION_PRESETS[0] !== undefined ? formatPresetNotation(TEXT_NOTATION_PRESETS[0]) : ''),
  );
  const mod = moduleById(moduleId);

  const triggerJsonDownload = (fileName: string, content: string): void => {
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleImportMidi = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file === undefined) return;
    try {
      if (/\.json$/i.test(file.name)) {
        const text = await file.text();
        const lang = Progress.getState().settings.language;
        const entry = importSongPackJson(text, lang);
        setPendingMidi(null);
        setImportError(null);
        go(`#/practice/blindplay/custom-${entry.id}`);
        return;
      }
      if (/\.(abc|jianpu|txt)$/i.test(file.name)) {
        const text = await file.text();
        const lang = Progress.getState().settings.language;
        const fallbackTitle = file.name.replace(/\.(abc|jianpu|txt)$/i, '').trim();
        const entry = importTextNotation(text, {
          ...(fallbackTitle.length > 0 ? { title: fallbackTitle } : {}),
          format: /\.abc$/i.test(file.name) ? 'abc' : /\.jianpu$/i.test(file.name) ? 'jianpu' : 'auto',
          lang,
        });
        setPendingMidi(null);
        setImportError(null);
        go(`#/practice/blindplay/custom-${entry.id}`);
        return;
      }
      const buf = await file.arrayBuffer();
      const inspection = inspectCustomMidiBuffer(buf);
      if (inspection.tracks.length >= 2) {
        const roles: Record<number, PendingTrackRole> = {};
        for (const tr of inspection.tracks) {
          roles[tr.trackIndex] = tr.suggestedRole;
        }
        setPendingMidi({
          fileName: file.name,
          buffer: buf,
          inspection,
          roles,
          richChords: true,
        });
        setImportError(null);
        return;
      }
      const entry = importCustomMidiFile(file.name, buf);
      setPendingMidi(null);
      setImportError(null);
      go(`#/practice/blindplay/custom-${entry.id}`);
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : t('module.blindplay.importMidiFailed'));
    }
  };

  const confirmPendingMidi = (): void => {
    if (pendingMidi === null) return;
    try {
      const rhTracks = Object.entries(pendingMidi.roles)
        .filter(([, role]) => role === 'rh')
        .map(([idx]) => Number(idx));
      const lhTracks = Object.entries(pendingMidi.roles)
        .filter(([, role]) => role === 'lh')
        .map(([idx]) => Number(idx));
      const entry = importCustomMidiFile(pendingMidi.fileName, pendingMidi.buffer, {
        rhTracks,
        lhTracks,
        richChords: pendingMidi.richChords,
      });
      setPendingMidi(null);
      setImportError(null);
      go(`#/practice/blindplay/custom-${entry.id}`);
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : t('module.blindplay.importMidiFailed'));
    }
  };

  if (mod === undefined) {
    return (
      <div className="page">
        <TopBar />
        <p className="muted">{t('module.notFound')}</p>
        <button type="button" className="btn" onClick={() => go('#/')}>
          {t('common.home')}
        </button>
      </div>
    );
  }

  const itemLabel = (id: string): string => {
    switch (moduleId) {
      case 'intervals':
        return INTERVALS[id]?.short ?? id;
      case 'chords':
        return CHORDS[id]?.short ?? id;
      case 'scales':
        return t(scaleNameKey(id));
      case 'degrees':
        return Progress.getState().settings.degreeLabels === 'number'
          ? (DEGREES[id]?.number ?? id)
          : (DEGREES[id]?.solfege ?? id);
      default:
        return id;
    }
  };

  const chipsFor = (level: LevelDef): string[] => {
    // 排序关卡的筹码是「几个音 · 哪一档」，这正是它练的东西。
    if (level.kind === 'rank') {
      return level.accompaniment === undefined
        ? [t('module.pitch.rank.chip', { n: level.noteCount }), t(`tier.${level.tier}`)]
        : [t('module.pitch.rank.chip', { n: level.noteCount }), t('module.pitch.chip.accompanied')];
    }
    if (level.kind === 'test') {
      return [t('module.pitch.chip.test', { total: level.groupCount }), t('module.pitch.chip.pass', { need: level.passNeed })];
    }
    if (level.kind === 'sing') {
      const base = level.ids.length === 0 ? [] : level.ids.map((id) => t((level.material === 'scale' ? SCALE_NAME_KEYS : INTERVAL_NAME_KEYS)[id] ?? id));
      return [...base, t('module.pitch.chip.sing', { n: level.rounds })];
    }
    if (level.kind === 'blindplay') {
      const handKey =
        level.hands === 'rh'
          ? 'blindplay.handRight'
          : level.hands === 'lh'
            ? 'blindplay.handLeft'
            : 'blindplay.handBoth';
      const phraseCount = BLIND_PIECES[level.pieceId]?.phraseIds.length ?? 0;
      const scopeKey =
        level.defaultScope === 'follow' || level.defaultScope === 'full'
          ? 'module.blindplay.chipFullSong'
          : 'module.blindplay.chipPhraseMode';
      const chips = [t(scopeKey), t(handKey), t('module.blindplay.chipPhrases', { n: phraseCount })];
      const rec = Progress.getBlindPieceRecord(level.pieceId);
      const mastered = Object.values(rec.phraseMastery).filter((v) => v === 1).length;
      if (mastered > 0) {
        chips.push(t('module.blindplay.chipMastered', { done: mastered, total: phraseCount }));
      }
      if (rec.bestTier !== null && rec.bestAccuracyPct > 0) {
        chips.push(
          t('module.blindplay.chipBest', {
            tier: t(`blindplay.tier.${rec.bestTier}`),
            acc: rec.bestAccuracyPct,
          }),
        );
      }
      return chips;
    }
    if (level.kind === 'rhythm') {
      return [t(`module.rhythm.chip.${level.tier}`)];
    }
    if (level.kind === 'harmonize') {
      return [t(`module.harmonize.chip.${level.tier}`)];
    }
    if ('items' in level) return level.items.map(itemLabel);
    if ('pool' in level) return level.pool.map(itemLabel);
    return [];
  };

  return (
    <div className="page" style={moduleColor(mod.color)}>
      <TopBar />
      <div className="mod-head">
        <button type="button" className="iconbtn" aria-label={t('common.back')} onClick={() => go('#/')}>
          ←
        </button>
        <span className="mod-icon">{mod.icon}</span>
        <div>
          <h1>{t(mod.titleKey)}</h1>
          <p className="muted">{t(mod.blurbKey)}</p>
        </div>
      </div>

      <div className="tipbox">
        <strong>{t('module.howToList')} · </strong>
        {t(mod.tipKey)}
      </div>

      {moduleId === 'blindplay' ? (
        <div className="blind-midi-import-bar">
          <input
            ref={fileInputRef}
            type="file"
            accept=".mid,.midi,.song.json,.json,.abc,.jianpu,.txt"
            style={{ display: 'none' }}
            onChange={(e) => void handleImportMidi(e)}
          />
          <button
            type="button"
            className="btn small"
            onClick={() => fileInputRef.current?.click()}
          >
            📂 {t('module.blindplay.importMidi')}
          </button>
          <button
            type="button"
            className={notationOpen ? 'btn small active' : 'btn small'}
            onClick={() => {
              setNotationOpen((v) => !v);
              setImportError(null);
            }}
          >
            📝 {t('module.blindplay.pasteNotationBtn')}
          </button>
          <button
            type="button"
            className="btn small"
            onClick={() => triggerJsonDownload('sample-twinkle-groove.song.json', sampleSongPackJson())}
          >
            📥 {t('module.blindplay.downloadSongPackTemplate')}
          </button>
          <span className="tiny muted">{t('module.blindplay.importMidiHint')}</span>
          {importError !== null ? <span className="tiny bad-text">{importError}</span> : null}
        </div>
      ) : null}

      {moduleId === 'blindplay' && notationOpen ? (
        <div className="card blind-notation-studio">
          <div className="bmtp-head">
            <strong>{t('module.blindplay.notationTitle')}</strong>
            <button
              type="button"
              className="btn small"
              onClick={() => setNotationOpen(false)}
            >
              ✕
            </button>
          </div>
          <div className="bns-presets">
            <span className="tiny muted">{t('module.blindplay.notationPresetsLabel')}</span>
            {TEXT_NOTATION_PRESETS.map((preset: TextNotationPresetDef) => {
              const label = t(`module.blindplay.notationPreset.${preset.id}`);
              return (
                <button
                  key={preset.id}
                  type="button"
                  className="btn small"
                  onClick={() => {
                    setNotationTitle(label);
                    setNotationFormat(preset.format);
                    setNotationText(formatPresetNotation(preset));
                    setImportError(null);
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <div className="bns-controls">
            <input
              type="text"
              className="bns-title-input"
              placeholder={t('module.blindplay.notationNamePlaceholder')}
              value={notationTitle}
              onChange={(e) => setNotationTitle(e.target.value)}
            />
            <div className="blind-seg">
              {(['auto', 'jianpu', 'abc'] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  className={notationFormat === fmt ? 'blind-seg-btn active' : 'blind-seg-btn'}
                  onClick={() => setNotationFormat(fmt)}
                >
                  {t(`module.blindplay.notationFmt.${fmt}`)}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn small primary"
              onClick={() => {
                try {
                  const lang = Progress.getState().settings.language;
                  const entry = importTextNotation(notationText, {
                    ...(notationTitle.trim().length > 0 ? { title: notationTitle.trim() } : {}),
                    format: notationFormat,
                    lang,
                  });
                  setNotationOpen(false);
                  setImportError(null);
                  go(`#/practice/blindplay/custom-${entry.id}`);
                } catch (err: unknown) {
                  setImportError(
                    err instanceof Error ? err.message : t('module.blindplay.importMidiFailed'),
                  );
                }
              }}
            >
              {t('module.blindplay.notationCompileStart')}
            </button>
          </div>
          <textarea
            className="bns-textarea"
            rows={6}
            placeholder={t('module.blindplay.notationPlaceholder')}
            value={notationText}
            onChange={(e) => setNotationText(e.target.value)}
          />
          <span className="tiny muted">{t('module.blindplay.notationSyntaxHint')}</span>
        </div>
      ) : null}

      {moduleId === 'blindplay' && pendingMidi !== null ? (
        <div className="card blind-midi-track-picker">
          <div className="bmtp-head">
            <strong>
              {t('module.blindplay.trackPickerTitle', {
                title: pendingMidi.fileName,
                bpm: pendingMidi.inspection.estimatedBpm,
              })}
            </strong>
            <div className="bmtp-actions">
              <label className="tiny" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                <input
                  type="checkbox"
                  checked={pendingMidi.richChords}
                  onChange={(e) =>
                    setPendingMidi({ ...pendingMidi, richChords: e.target.checked })
                  }
                />
                {t('module.blindplay.trackRichChords')}
              </label>
              <button type="button" className="btn small" onClick={confirmPendingMidi}>
                {t('module.blindplay.trackConfirmImport')}
              </button>
              <button
                type="button"
                className="btn small"
                onClick={() => setPendingMidi(null)}
              >
                {t('common.back')}
              </button>
            </div>
          </div>
          <div className="bmtp-list">
            {pendingMidi.inspection.tracks.map((tr) => {
              const role = pendingMidi.roles[tr.trackIndex] ?? tr.suggestedRole;
              return (
                <div key={tr.trackIndex} className="bmtp-row">
                  <span className="bmtp-name">
                    #{tr.trackIndex + 1} {tr.name || t('module.blindplay.trackUnnamed')} ·{' '}
                    <span className="muted tiny">
                      {t('module.blindplay.trackNotesCount', { n: tr.noteCount })}
                    </span>
                  </span>
                  <div className="blind-seg">
                    {(['rh', 'lh', 'ignore'] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        className={role === r ? 'blind-seg-btn active' : 'blind-seg-btn'}
                        onClick={() =>
                          setPendingMidi({
                            ...pendingMidi,
                            roles: { ...pendingMidi.roles, [tr.trackIndex]: r },
                          })
                        }
                      >
                        {t(`module.blindplay.trackRole.${r}`)}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {moduleId === 'blindplay' && customMidiList.length > 0 ? (
        <div className="level-list" style={{ marginBottom: '0.85rem' }}>
          {customMidiList.map((entry) => {
            const handKey =
              entry.piece.hands === 'rh'
                ? 'blindplay.handRight'
                : entry.piece.hands === 'lh'
                  ? 'blindplay.handLeft'
                  : 'blindplay.handBoth';
            return (
              <div key={entry.id} className="card level-row custom-midi-row">
                <div className="lv-num">♫</div>
                <button
                  type="button"
                  className="lv-main custom-midi-open"
                  onClick={() => go(`#/practice/blindplay/custom-${entry.id}`)}
                >
                  <div className="lv-name">{entry.title}</div>
                  <div className="lv-chips">
                    <span className="chip">{t('module.blindplay.chipCustomMidi')}</span>
                    <span className="chip">{t(handKey)}</span>
                    <span className="chip">
                      {t('module.blindplay.chipPhrases', { n: entry.piece.phrases.length })}
                    </span>
                  </div>
                </button>
                <div className="lv-side">
                  <button
                    type="button"
                    className="btn small"
                    aria-label={t('module.blindplay.exportSongPack')}
                    title={t('module.blindplay.exportSongPack')}
                    onClick={() =>
                      triggerJsonDownload(
                        `${entry.title.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.song.json`,
                        serializeEntryToSongPackJson(entry),
                      )
                    }
                  >
                    ⬇ JSON
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    aria-label={t('module.blindplay.removeCustomMidi')}
                    onClick={() => removeCustomMidiPiece(entry.id)}
                  >
                    ✕
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      <div className="level-list">
        {mod.levels.map((level, index) => {
          const section = level.sectionKey ?? null;
          const previousSection = mod.levels[index - 1]?.sectionKey ?? null;
          const sectionHeader =
            section !== null && section !== previousSection ? (
              <div className="lv-section" key={`section-${section}`}>
                <h2>{t(section)}</h2>
                {level.sectionTipKey === undefined ? null : <p className="muted">{t(level.sectionTipKey)}</p>}
              </div>
            ) : null;
          const unlocked = Progress.isLevelUnlocked(moduleId, index);
          const complete = Progress.isLevelComplete(moduleId, index);
          const stats = Progress.levelStats(moduleId, index);
          const chips = chipsFor(level);

          const status = complete ? (
            <span className="lv-status done">✓</span>
          ) : unlocked ? (
            <Ring pct={Progress.levelProgress(moduleId, index)} size={34} stroke={4} />
          ) : (
            <span className="lv-status locked">🔒</span>
          );

          const isCurrent = index === Progress.currentLevelIndex(moduleId);
          const className = `card level-row kind-${level.kind}${unlocked ? '' : ' locked'}${complete ? ' complete' : ''}${isCurrent ? ' is-current' : ''}`;
          const body = (
            <>
              <div className="lv-num">{index + 1}</div>
              <div className="lv-main">
                <div className="lv-name">{t(level.nameKey)}</div>
                <div className="lv-hint">{unlocked ? t(level.hintKey) : t('module.lockedHint')}</div>
                {chips.length > 0 ? (
                  <div className="lv-chips">
                    {chips.map((chip, chipIndex) => (
                      <span key={`${chip}-${chipIndex}`} className="chip">
                        {chip}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
              <div className="lv-side">
                {stats.a > 0 ? <span className="lv-acc">{level.kind === 'sing' ? t('sing.selfLabel') : ''} {formatPct(stats.c, stats.a)}</span> : null}
                {status}
              </div>
            </>
          );

          return (
            <div className="lv-entry" key={level.id}>
              {sectionHeader}
              {unlocked ? (
                <button type="button" className={className} onClick={() => go(`#/practice/${moduleId}/${index}`)}>
                  {body}
                </button>
              ) : (
                <div className={className}>{body}</div>
              )}
              {Progress.shouldReviewPrevious(moduleId, index) ? (
                <button type="button" className="btn small review-hint" onClick={() => go(`#/practice/${moduleId}/${index - 1}`)}>
                  {t('module.pitch.reviewPrevious')}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      {Progress.getState().settings.freeRoam ? null : (
        <p className="tiny muted" style={{ textAlign: 'center', marginTop: '0.9rem' }}>
          {t('module.freeRoamHint')}{' '}
          <a href="#/settings">{t('nav.settings')}</a>。
        </p>
      )}
    </div>
  );
}
