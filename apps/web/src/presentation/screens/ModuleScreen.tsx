/**
 * 模块页：一关一关的阶梯，带进度圆环、筹码与解锁状态。
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent, type JSX } from 'react';
import { moduleById, type LevelDef } from '../../course/curriculum';
import {
  BLIND_PIECES,
  CHORDS,
  DEGREES,
  INTERVALS,
  TEXT_NOTATION_PRESETS,
  buildRepertoirePracticeSession,
  type MidiInspection,
  type OpenRepertoireSongMeta,
  type RepertoireBarPhraseSlice,
  type RepertoireBarsPerPhrase,
  type RepertoireMusicalSection,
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
import {
  getPreferredBarsPerPhrase,
  getPreferredRepertoireScope,
  pop909PieceId,
  prefetchPop909Batch,
  prefetchPop909Song,
  retryPop909Catalog,
  setPreferredBarsPerPhrase,
  setPreferredRepertoireScope,
  usePop909Catalog,
  usePop909Song,
} from '../../infrastructure/repertoire/open-repertoire-store';
import {
  formatChordProgressionShort,
  setBlindPieceCursor,
} from '../../questions/blindplay';
import {
  pitchClassLabel,
  setSongChordDrillBridge,
} from '../../questions';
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

type ArtistFilterId =
  | 'all'
  | 'jaychou'
  | 'jjlin'
  | 'eason'
  | 'teresa'
  | 'faye'
  | 'jacky'
  | 'stefanie'
  | 'mayday'
  | 'practiced';

const ARTIST_FILTERS: readonly {
  readonly id: ArtistFilterId;
  readonly labelKey: string;
  readonly matchArtist?: string;
}[] = [
  { id: 'all', labelKey: 'module.blindplay.pop909FilterAll' },
  { id: 'jaychou', labelKey: 'module.blindplay.pop909Artist.jaychou', matchArtist: '\u5468\u6770\u4f26' },
  { id: 'jjlin', labelKey: 'module.blindplay.pop909Artist.jjlin', matchArtist: '\u6797\u4fca\u6770' },
  { id: 'eason', labelKey: 'module.blindplay.pop909Artist.eason', matchArtist: '\u9648\u5955\u8fc5' },
  { id: 'teresa', labelKey: 'module.blindplay.pop909Artist.teresa', matchArtist: '\u9093\u4e3d\u541b' },
  { id: 'faye', labelKey: 'module.blindplay.pop909Artist.faye', matchArtist: '\u738b\u83f2' },
  { id: 'jacky', labelKey: 'module.blindplay.pop909Artist.jacky', matchArtist: '\u5f20\u5b66\u53cb' },
  { id: 'stefanie', labelKey: 'module.blindplay.pop909Artist.stefanie', matchArtist: '\u5b59\u71d5\u59ff' },
  { id: 'mayday', labelKey: 'module.blindplay.pop909Artist.mayday', matchArtist: '\u4e94\u6708\u5929' },
  { id: 'practiced', labelKey: 'module.blindplay.pop909FilterPracticed' },
];

const REPERTOIRE_BAR_OPTIONS: readonly RepertoireBarsPerPhrase[] = [1, 2, 4, 8];
const REPERTOIRE_PAGE_STEP = 36;
const CHORD_KEY_ROOTS: readonly number[] = [60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71];
const CUSTOM_CHORD_EXAMPLES: readonly string[] = [
  'C G Am Em F C Dm7 G7',
  'F G Em Am Dm7 G7 C',
  'C Gsus4 G Am7 F C/E Dm7 G7',
];

function CustomChordDrillPanel(): JSX.Element {
  const t = useT();
  const [rawInput, setRawInput] = useState<string>(CUSTOM_CHORD_EXAMPLES[0]!);
  const [keyRoot, setKeyRoot] = useState<number>(60);

  const parsedChords = useMemo(
    () =>
      rawInput
        .split(/[\s,，→\-|]+/)
        .map((token) => token.trim())
        .filter((token) => token.length > 0),
    [rawInput],
  );

  const handleLaunch = (): void => {
    if (parsedChords.length === 0) return;
    setSongChordDrillBridge({
      songTitle: parsedChords.join(' → '),
      backHash: '#/module/chordtransitions',
      keyRoot,
      rawChordSymbols: parsedChords,
      isCustomProgression: true,
    });
    go('#/practice/chordtransitions/song-drill');
  };

  return (
    <section className="card chord-custom-launcher" aria-label={t('module.chordtransitions.customTitle')}>
      <div className="ccl-head">
        <div>
          <h2 className="ccl-title">🎹 {t('module.chordtransitions.customTitle')}</h2>
          <p className="tiny muted ccl-sub">{t('module.chordtransitions.customSub')}</p>
        </div>
        <select
          className="blind-select"
          value={keyRoot}
          aria-label={t('chordtransition.keySelectAria')}
          onChange={(ev) => setKeyRoot(Number(ev.target.value))}
        >
          {CHORD_KEY_ROOTS.map((midi) => (
            <option key={midi} value={midi}>
              {t('chordtransition.keyOption', { key: pitchClassLabel(midi % 12, midi) })}
            </option>
          ))}
        </select>
      </div>

      <div className="ccl-input-row">
        <input
          type="text"
          className="pop909-search ccl-input"
          value={rawInput}
          placeholder={t('module.chordtransitions.customPlaceholder')}
          aria-label={t('module.chordtransitions.customTitle')}
          onChange={(ev) => setRawInput(ev.target.value)}
          onKeyDown={(ev) => {
            if (ev.key === 'Enter') {
              ev.preventDefault();
              handleLaunch();
            }
          }}
        />
        <button
          type="button"
          className="btn primary"
          disabled={parsedChords.length === 0}
          onClick={handleLaunch}
        >
          {t('module.chordtransitions.customLaunch')} →
        </button>
      </div>

      <div className="ccl-examples">
        <span className="tiny muted">{t('module.chordtransitions.customExamplesLabel')}</span>
        {CUSTOM_CHORD_EXAMPLES.map((example) => (
          <button
            key={example}
            type="button"
            className={rawInput === example ? 'pop909-pill active' : 'pop909-pill'}
            onClick={() => setRawInput(example)}
          >
            {example.split(' ').join(' → ')}
          </button>
        ))}
      </div>
    </section>
  );
}

function formatRepertoireKey(rawKey: string | undefined): string | null {
  if (rawKey === undefined || rawKey.trim().length === 0 || rawKey === 'N') {
    return null;
  }
  return rawKey.replace(':maj', '').replace(':min', 'm');
}

function isSongPracticed(songId: string): boolean {
  const rec = Progress.getBlindPieceRecord(pop909PieceId(songId));
  return rec.bestAccuracyPct > 0 || Object.keys(rec.phraseMastery).length > 0;
}

type SliceMetaItem = Omit<RepertoireBarPhraseSlice, 'startStep' | 'endStep'>;

interface SectionSliceGroup {
  readonly section: RepertoireMusicalSection;
  readonly isChorusHighlight: boolean;
  readonly startBar: number;
  readonly endBar: number;
  readonly slices: readonly SliceMetaItem[];
}

function groupSlicesBySection(slices: readonly SliceMetaItem[]): readonly SectionSliceGroup[] {
  const groups: SectionSliceGroup[] = [];
  for (const sl of slices) {
    const sec: RepertoireMusicalSection = sl.musicalSection ?? 'verse';
    const prev = groups[groups.length - 1];
    if (prev !== undefined && prev.section === sec) {
      groups[groups.length - 1] = {
        ...prev,
        isChorusHighlight: prev.isChorusHighlight || sl.isChorusHighlight,
        endBar: sl.endBar,
        slices: [...prev.slices, sl],
      };
    } else {
      groups.push({
        section: sec,
        isChorusHighlight: sl.isChorusHighlight,
        startBar: sl.startBar,
        endBar: sl.endBar,
        slices: [sl],
      });
    }
  }
  return groups;
}

function Pop909BarDrillDrawer({
  songId,
  barsPerPhrase,
  onClose,
}: {
  songId: string;
  barsPerPhrase: RepertoireBarsPerPhrase;
  onClose: () => void;
}): JSX.Element {
  const t = useT();
  const { status, song, error, retry } = usePop909Song(songId);
  const pieceId = pop909PieceId(songId);
  const rec = Progress.getBlindPieceRecord(pieceId);

  const slicesMeta = useMemo((): readonly SliceMetaItem[] => {
    if (song === undefined) return [];
    const rep = buildRepertoirePracticeSession(song.performance, song.meta, song.annotation, {
      barsPerPhrase,
      handFocus: 'rh',
      phraseIndices: [0],
    });
    return rep.allSlicesMeta;
  }, [barsPerPhrase, song]);

  const sectionGroups = useMemo(() => groupSlicesBySection(slicesMeta), [slicesMeta]);

  const launchSliceDrill = (phraseIndex: number): void => {
    setBlindPieceCursor(pieceId, phraseIndex);
    Progress.updateBlindPiecePrefs(pieceId, {
      barsPerPhrase,
      scope: 'phrase',
      lastPhraseIndex: phraseIndex,
    });
    go(`#/practice/blindplay/pop909-${songId}`);
  };

  const firstChorus = useMemo(
    () =>
      slicesMeta.find((s) => s.isChorusHighlight) ??
      slicesMeta.find((s) => s.musicalSection === 'chorus'),
    [slicesMeta],
  );

  const launchRandomSlice = (): void => {
    if (slicesMeta.length === 0) {
      launchSliceDrill(0);
      return;
    }
    const unmastered = slicesMeta.filter((s) => rec.phraseMastery[String(s.phraseIndex)] !== 1);
    const pool = unmastered.length > 0 ? unmastered : slicesMeta;
    const picked = pool[Math.floor(Math.random() * pool.length)] ?? slicesMeta[0]!;
    launchSliceDrill(picked.phraseIndex);
  };

  return (
    <div className="pop909-drill-drawer" role="region" aria-label={t('module.blindplay.drillDrawerAria')}>
      <div className="pdd-head">
        <div className="pdd-title-wrap">
          <span className="pop909-id">#{songId}</span>
          <strong className="pdd-title">
            {song !== undefined ? `${song.meta.title} · ${song.meta.artist}` : `POP909 #${songId}`}
          </strong>
          {slicesMeta.length > 0 ? (
            <span className="tiny muted">
              {t('module.blindplay.drillTotalSlices', {
                slices: slicesMeta.length,
                bars: barsPerPhrase,
              })}
            </span>
          ) : null}
        </div>
        <div className="pdd-quick-actions">
          {firstChorus !== undefined ? (
            <button
              type="button"
              className="btn small primary"
              onClick={() => launchSliceDrill(firstChorus.phraseIndex)}
            >
              ★ {t('module.blindplay.drillJumpChorus')}
            </button>
          ) : null}
          <button
            type="button"
            className="btn small"
            onClick={launchRandomSlice}
          >
            🎲 {t('module.blindplay.drillRandomSlice', { n: barsPerPhrase })}
          </button>
          <button
            type="button"
            className="btn small"
            onClick={() => launchSliceDrill(0)}
          >
            ▶ {t('module.blindplay.drillFromStart')}
          </button>
          <button
            type="button"
            className="btn small"
            aria-label={t('common.back')}
            onClick={onClose}
          >
            ✕
          </button>
        </div>
      </div>

      {status === 'loading' || status === 'idle' ? (
        <div className="tiny muted pdd-loading">{t('blindplay.repertoire.loadingSong')}</div>
      ) : status === 'error' ? (
        <div className="pdd-loading">
          <span className="bad-text tiny">{error ?? t('blindplay.repertoire.loadFailed')}</span>
          <button type="button" className="btn small" onClick={retry}>
            {t('blindplay.repertoire.retry')}
          </button>
        </div>
      ) : (
        <div className="pdd-sections">
          {sectionGroups.map((grp, gIdx) => {
            const sectionLabel = grp.isChorusHighlight
              ? `★ ${t('module.blindplay.sectionChorusHighlight')}`
              : t(`blindplay.section.${grp.section}`);
            const barSpanText =
              grp.startBar === grp.endBar
                ? t('blindplay.repertoire.barSingle', { bar: grp.startBar })
                : t('blindplay.repertoire.barRange', { start: grp.startBar, end: grp.endBar });
            return (
              <div
                key={`${grp.section}-${gIdx}-${grp.startBar}`}
                className={grp.isChorusHighlight ? 'pdd-sec-group is-chorus' : 'pdd-sec-group'}
              >
                <div className="pdd-sec-head">
                  <span className="pdd-sec-tag">{sectionLabel}</span>
                  <span className="tiny muted">{barSpanText}</span>
                </div>
                <div className="pdd-mini-grid">
                  {grp.slices.map((sl) => {
                    const mastered = rec.phraseMastery[String(sl.phraseIndex)] === 1;
                    const chordStr = formatChordProgressionShort(sl.chords, 3);
                    const barText =
                      sl.startBar === sl.endBar
                        ? t('blindplay.repertoire.barSingle', { bar: sl.startBar })
                        : t('blindplay.repertoire.barRange', {
                            start: sl.startBar,
                            end: sl.endBar,
                          });
                    const stars = '★'.repeat(sl.difficulty);
                    const cls = ['pdd-mini-card'];
                    if (sl.isChorusHighlight) cls.push('is-chorus');
                    if (mastered) cls.push('is-mastered');
                    return (
                      <button
                        key={sl.phraseId}
                        type="button"
                        className={cls.join(' ')}
                        onClick={() => launchSliceDrill(sl.phraseIndex)}
                      >
                        <div className="pmc-top">
                          <strong className="pmc-bars">
                            {barText}
                            {sl.isChorusHighlight ? ' ★' : ''}
                          </strong>
                          <span className="pmc-diff" aria-hidden="true">
                            {stars}
                          </span>
                        </div>
                        {chordStr.length > 0 ? (
                          <div className="pmc-chords">{chordStr}</div>
                        ) : null}
                        <div className="pmc-foot">
                          <span>{t('module.blindplay.drillNotesCount', { n: sl.noteCount })}</span>
                          {mastered ? (
                            <span className="pmc-mastered">
                              ✓ {t('module.blindplay.drillMasteredBadge')}
                            </span>
                          ) : null}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ModuleScreen({ moduleId }: { moduleId: string }): JSX.Element {
  const t = useT();
  useProgressVersion();
  const customMidiList = useSyncExternalStore(subscribeCustomMidi, getCustomMidiSnapshot);
  const pop909Catalog = usePop909Catalog();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [pendingMidi, setPendingMidi] = useState<PendingMidiDraft | null>(null);
  const [notationOpen, setNotationOpen] = useState(false);
  const [notationTitle, setNotationTitle] = useState('');
  const [notationFormat, setNotationFormat] = useState<TextNotationFormat>('auto');
  const [repQuery, setRepQuery] = useState('');
  const [repArtistFilter, setRepArtistFilter] = useState<ArtistFilterId>('all');
  const [repVisibleCount, setRepVisibleCount] = useState(REPERTOIRE_PAGE_STEP);
  const [expandedPopId, setExpandedPopId] = useState<string | null>(null);

  const preferredBars = getPreferredBarsPerPhrase();
  const preferredScope = getPreferredRepertoireScope();

  const filteredPop909Songs = useMemo((): readonly OpenRepertoireSongMeta[] => {
    if (moduleId !== 'blindplay' || pop909Catalog.songs.length === 0) {
      return [];
    }
    const q = repQuery.trim().toLowerCase();
    const activeFilter = ARTIST_FILTERS.find((f) => f.id === repArtistFilter);
    return pop909Catalog.songs.filter((song) => {
      if (repArtistFilter === 'practiced' && !isSongPracticed(song.id)) {
        return false;
      }
      if (
        activeFilter?.matchArtist !== undefined &&
        !song.artist.includes(activeFilter.matchArtist)
      ) {
        return false;
      }
      if (q.length === 0) {
        return true;
      }
      return (
        song.id.toLowerCase().includes(q) ||
        song.title.toLowerCase().includes(q) ||
        song.artist.toLowerCase().includes(q)
      );
    });
  }, [moduleId, pop909Catalog.songs, repArtistFilter, repQuery]);

  // 空闲期后台静默预热代表曲目（#236 发如雪、#516 晴天、#640 甜蜜蜜）与前几张可见卡片
  useEffect(() => {
    if (moduleId !== 'blindplay' || pop909Catalog.status !== 'ready') {
      return;
    }
    const visibleTop = filteredPop909Songs.slice(0, 3).map((s) => s.id);
    prefetchPop909Batch(['236', '516', '640', ...visibleTop]);
  }, [filteredPop909Songs, moduleId, pop909Catalog.status]);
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
      const scopeKey =
        level.defaultScope === 'follow' || level.defaultScope === 'full'
          ? 'module.blindplay.chipFullSong'
          : 'module.blindplay.chipPhraseMode';
      if (level.pop909Id !== undefined) {
        const popMeta = pop909Catalog.byId.get(level.pop909Id);
        const rec = Progress.getBlindPieceRecord(level.pieceId);
        const bars = rec.barsPerPhrase ?? level.barsPerPhrase ?? preferredBars;
        const chips = [
          `POP909 #${level.pop909Id}`,
          t(scopeKey),
          t(handKey),
          t('module.blindplay.pop909SliceChip', { n: bars }),
        ];
        if (popMeta?.barCount !== undefined && popMeta.barCount > 0) {
          chips.push(t('module.blindplay.pop909Bars', { n: popMeta.barCount }));
        }
        const mastered = Object.values(rec.phraseMastery).filter((v) => v === 1).length;
        if (mastered > 0) {
          chips.push(t('module.blindplay.pop909MasteredCount', { done: mastered }));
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
      const phraseCount = BLIND_PIECES[level.pieceId]?.phraseIds.length ?? 0;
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
    if (level.kind === 'chordtransition') {
      const mode = level.defaultHandsMode ?? 'both-pop';
      const voicing = level.defaultVoicingStyle ?? 'smooth';
      const chips = [
        t(`chordtransition.handsMode.${mode}`),
        t(`chordtransition.voicing.${voicing}`),
      ];
      if (level.defaultKeyRoot !== undefined && level.defaultKeyRoot % 12 !== 0) {
        chips.push(
          t('chordtransition.keyOption', {
            key: pitchClassLabel(level.defaultKeyRoot % 12, level.defaultKeyRoot),
          }),
        );
      }
      return chips;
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

      {moduleId === 'chordtransitions' ? <CustomChordDrillPanel /> : null}

      {moduleId === 'blindplay' ? (
        <section className="card pop909-browser" aria-label={t('module.blindplay.pop909Title')}>
          <div className="pop909-head">
            <div>
              <h2 className="pop909-title">{t('module.blindplay.pop909Title')}</h2>
              <p className="tiny muted pop909-sub">{t('module.blindplay.pop909Sub')}</p>
            </div>
            <div className="pop909-slice-controls">
              <div className="blind-seg" role="group" aria-label={t('blindplay.barsPerPhraseLabel')}>
                {REPERTOIRE_BAR_OPTIONS.map((bars) => (
                  <button
                    key={bars}
                    type="button"
                    className={preferredBars === bars ? 'blind-seg-btn active' : 'blind-seg-btn'}
                    onClick={() => setPreferredBarsPerPhrase(bars)}
                  >
                    {bars === 1
                      ? t('module.blindplay.pop909PerQuizBarsFirst', { n: bars })
                      : t('module.blindplay.pop909PerQuizBars', { n: bars })}
                  </button>
                ))}
              </div>
              <div className="blind-seg" role="group" aria-label={t('blindplay.scopeLabel')}>
                {(['phrase', 'follow'] as const).map((sc) => (
                  <button
                    key={sc}
                    type="button"
                    className={preferredScope === sc ? 'blind-seg-btn active' : 'blind-seg-btn'}
                    onClick={() => setPreferredRepertoireScope(sc)}
                  >
                    {t(
                      sc === 'follow'
                        ? 'module.blindplay.pop909ModeFollow'
                        : 'module.blindplay.pop909ModePhrase',
                    )}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="pop909-search-row">
            <input
              type="search"
              className="pop909-search-input"
              placeholder={t('module.blindplay.pop909SearchPlaceholder')}
              aria-label={t('module.blindplay.pop909SearchPlaceholder')}
              value={repQuery}
              onChange={(e) => {
                setRepQuery(e.target.value);
                setRepVisibleCount(REPERTOIRE_PAGE_STEP);
              }}
            />
            {repQuery.length > 0 ? (
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  setRepQuery('');
                  setRepVisibleCount(REPERTOIRE_PAGE_STEP);
                }}
              >
                ✕
              </button>
            ) : null}
          </div>

          <div className="pop909-filter-pills" role="group" aria-label={t('module.blindplay.pop909ArtistFilterLabel')}>
            {ARTIST_FILTERS.map((filter) => {
              const label =
                filter.id === 'all'
                  ? t(filter.labelKey, { n: pop909Catalog.songs.length || 909 })
                  : t(filter.labelKey);
              return (
                <button
                  key={filter.id}
                  type="button"
                  className={
                    repArtistFilter === filter.id
                      ? 'pop909-filter-pill active'
                      : 'pop909-filter-pill'
                  }
                  onClick={() => {
                    setRepArtistFilter(filter.id);
                    setRepVisibleCount(REPERTOIRE_PAGE_STEP);
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {expandedPopId !== null ? (
            <Pop909BarDrillDrawer
              songId={expandedPopId}
              barsPerPhrase={preferredBars}
              onClose={() => setExpandedPopId(null)}
            />
          ) : null}

          {pop909Catalog.status === 'loading' || pop909Catalog.status === 'idle' ? (
            <div className="pop909-empty muted tiny">{t('module.blindplay.pop909Loading')}</div>
          ) : pop909Catalog.status === 'error' ? (
            <div className="pop909-empty">
              <span className="bad-text tiny">{t('module.blindplay.pop909LoadError')}</span>
              <button type="button" className="btn small" onClick={retryPop909Catalog}>
                {t('blindplay.repertoire.retry')}
              </button>
            </div>
          ) : filteredPop909Songs.length === 0 ? (
            <div className="pop909-empty muted tiny">{t('module.blindplay.pop909NoMatch')}</div>
          ) : (
            <>
              <div className="pop909-grid">
                {filteredPop909Songs.slice(0, repVisibleCount).map((song) => {
                  const pieceId = pop909PieceId(song.id);
                  const rec = Progress.getBlindPieceRecord(pieceId);
                  const mastered = Object.values(rec.phraseMastery).filter((v) => v === 1).length;
                  const cleanKey = formatRepertoireKey(song.key);
                  const isExpanded = expandedPopId === song.id;
                  return (
                    <div
                      key={song.id}
                      className={isExpanded ? 'pop909-card is-expanded' : 'pop909-card'}
                      onPointerEnter={() => prefetchPop909Song(song.id)}
                      onFocus={() => prefetchPop909Song(song.id)}
                    >
                      <button
                        type="button"
                        className="pop909-card-open"
                        onClick={() => {
                          Progress.updateBlindPiecePrefs(pieceId, {
                            barsPerPhrase: preferredBars,
                            scope: preferredScope,
                          });
                          go(`#/practice/blindplay/pop909-${song.id}`);
                        }}
                      >
                        <div className="pop909-card-top">
                          <span className="pop909-id">#{song.id}</span>
                          <span className="pop909-song-name">{song.title}</span>
                          {rec.bestAccuracyPct > 0 ? (
                            <span className="pop909-acc-badge">{rec.bestAccuracyPct}%</span>
                          ) : null}
                        </div>
                        <div className="pop909-card-artist">{song.artist}</div>
                        <div className="pop909-card-meta">
                          {cleanKey !== null ? <span className="chip">{cleanKey}</span> : null}
                          {song.bpm !== undefined && song.bpm > 0 ? (
                            <span className="chip">{song.bpm} BPM</span>
                          ) : null}
                          {song.barCount !== undefined && song.barCount > 0 ? (
                            <span className="chip">
                              {t('module.blindplay.pop909Bars', { n: song.barCount })}
                            </span>
                          ) : null}
                          {mastered > 0 ? (
                            <span className="chip pop909-chip-good">
                              ✓ {t('module.blindplay.pop909MasteredCount', { done: mastered })}
                            </span>
                          ) : null}
                        </div>
                      </button>
                      <div className="pop909-card-actions">
                        <button
                          type="button"
                          className={isExpanded ? 'pop909-drill-btn active' : 'pop909-drill-btn'}
                          onClick={() => setExpandedPopId(isExpanded ? null : song.id)}
                        >
                          🧩{' '}
                          {t(
                            isExpanded
                              ? 'module.blindplay.pop909CollapseBars'
                              : 'module.blindplay.pop909ExpandBars',
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="pop909-footer">
                <span className="tiny muted">
                  {t('module.blindplay.pop909ShowingCount', {
                    shown: Math.min(repVisibleCount, filteredPop909Songs.length),
                    total: filteredPop909Songs.length,
                  })}
                </span>
                {repVisibleCount < filteredPop909Songs.length ? (
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => setRepVisibleCount((c) => c + REPERTOIRE_PAGE_STEP)}
                  >
                    {t('module.blindplay.pop909ShowMore')}
                  </button>
                ) : null}
              </div>
            </>
          )}
        </section>
      ) : null}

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
