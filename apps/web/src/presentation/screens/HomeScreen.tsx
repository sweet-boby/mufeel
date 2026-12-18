/**
 * 首页：流行歌曲 5 步实战主线（Song-First Hero + 909 首即时搜索）+ 11 个专项练功房模块。
 */

import { useMemo, useState, type JSX } from 'react';
import type { OpenRepertoireSongMeta } from '@yuegan/core';
import { MODULES, moduleById } from '../../course/curriculum';
import { useT } from '../../i18n';
import * as Progress from '../../infrastructure/progress';
import {
  normalizePop909Id,
  prefetchPop909Song,
  usePop909Catalog,
} from '../../infrastructure/repertoire/open-repertoire-store';
import { Ring, TopBar, moduleColor } from '../components/Chrome';
import { go, useProgressVersion } from '../hooks';
import { APP_VERSION, UPSTREAM_NAME, UPSTREAM_URL } from '../../app/config';
import '../styles.css';

const PRIORITY_STARTER_IDS: readonly string[] = ['714', '346', '330', '150', '236'];
const SEARCH_PAGE_STEP = 15;

const STEP_SHORT_KEYS: Readonly<Record<1 | 2 | 3 | 4 | 5, string>> = {
  1: 'songJourney.stepShort.1',
  2: 'songJourney.stepShort.2',
  3: 'songJourney.stepShort.3',
  4: 'songJourney.stepShort.4',
  5: 'songJourney.stepShort.5',
};

export function HomeScreen(): JSX.Element {
  const t = useT();
  useProgressVersion();
  const state = Progress.getState();
  const catalog = usePop909Catalog();

  const [query, setQuery] = useState<string>('');
  const [simpleSlowOnly, setSimpleSlowOnly] = useState<boolean>(false);
  const [searchLimit, setSearchLimit] = useState<number>(SEARCH_PAGE_STEP);
  const [legacyExpanded, setLegacyExpanded] = useState<boolean>(true);

  const activeJourney = Progress.getActiveSongJourney();
  const activeJourneyMeta =
    activeJourney !== null
      ? catalog.byId.get(normalizePop909Id(activeJourney.songId)) ?? null
      : null;

  const starterSongs = useMemo<readonly OpenRepertoireSongMeta[]>(() => {
    if (catalog.status !== 'ready') return [];
    const picked: OpenRepertoireSongMeta[] = [];
    const pickedIds = new Set<string>();

    for (const id of PRIORITY_STARTER_IDS) {
      const hit = catalog.byId.get(id);
      if (hit !== undefined && !pickedIds.has(hit.id)) {
        picked.push(hit);
        pickedIds.add(hit.id);
      }
    }

    const slowBallads = catalog.songs
      .filter(
        (s) =>
          !pickedIds.has(s.id) &&
          (s.starterScore ?? 0) === 5 &&
          (s.uniqueChordCount ?? s.coreDegrees?.length ?? 9) <= 4 &&
          (s.bpm ?? 90) <= 85,
      )
      .sort((a, b) => (a.bpm ?? 90) - (b.bpm ?? 90) || a.id.localeCompare(b.id));

    for (const s of slowBallads) {
      if (picked.length >= 6) break;
      picked.push(s);
      pickedIds.add(s.id);
    }

    if (picked.length < 6) {
      for (const s of catalog.songs) {
        if (picked.length >= 6) break;
        if (!pickedIds.has(s.id)) {
          picked.push(s);
          pickedIds.add(s.id);
        }
      }
    }

    return picked.slice(0, 6);
  }, [catalog.byId, catalog.songs, catalog.status]);

  const filteredSongs = useMemo<readonly OpenRepertoireSongMeta[]>(() => {
    if (catalog.status !== 'ready') return [];
    const q = query.trim().toLowerCase();
    return catalog.songs.filter((s) => {
      if (simpleSlowOnly && (s.starterScore ?? 0) < 4) {
        return false;
      }
      if (q.length === 0) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.artist.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q)
      );
    });
  }, [catalog.songs, catalog.status, query, simpleSlowOnly]);

  const visibleSearchSongs = useMemo(
    () => filteredSongs.slice(0, searchLimit),
    [filteredSongs, searchLimit],
  );

  const rec = Progress.recommendation();
  const recMod = moduleById(rec.moduleId) ?? (MODULES[0] as (typeof MODULES)[number]);
  const recLevel = recMod.levels[rec.levelIdx] ?? (recMod.levels[0] as (typeof recMod.levels)[number]);
  const anyStarted = MODULES.some((mod) => Progress.moduleStarted(mod.id));
  const streak = state.streak;

  const renderSongCard = (song: OpenRepertoireSongMeta): JSX.Element => {
    const chordCount = song.uniqueChordCount ?? song.coreDegrees?.length ?? 4;
    const bpm = Math.round(song.bpm ?? 72);
    const journey = Progress.getSongJourney(song.id);
    const stepsDone = journey?.stepCompleted.filter(Boolean).length ?? 0;

    return (
      <button
        key={song.id}
        type="button"
        className="song-card"
        onMouseEnter={() => prefetchPop909Song(song.id)}
        onFocus={() => prefetchPop909Song(song.id)}
        onClick={() => go(`#/song/${song.id}`)}
      >
        <div className="song-card-top">
          <span className="song-card-title">{song.title}</span>
          <span className="song-card-id">#{song.id}</span>
        </div>
        <div className="song-card-artist">{song.artist}</div>
        <div className="song-card-chips">
          <span className="song-chip">{t('songHome.chipChords', { n: chordCount })}</span>
          <span className="song-chip">{t('songHome.chipBpm', { bpm })}</span>
          <span className="song-chip is-teal">{t('songHome.chipWhiteKey')}</span>
          {stepsDone > 0 ? (
            <span className="song-chip is-done">
              {t('songHome.chipStepsDone', { done: stepsDone })}
            </span>
          ) : null}
        </div>
      </button>
    );
  };

  return (
    <div className="page">
      <TopBar />
      {streak.current > 0 ? (
        <div className="streak-banner">
          {t('home.streak', { days: streak.current })}
          {streak.best > streak.current ? (
            <span className="muted"> · {t('home.streakBest', { days: streak.best })}</span>
          ) : null}
        </div>
      ) : null}

      {/* Primary Hero: Song-First 5-Step Journey */}
      <section className="song-hero">
        <div className="song-hero-head">
          <span className="song-hero-kicker">{t('songHome.heroKicker')}</span>
          <h1 className="song-hero-title">{t('songHome.heroTitle')}</h1>
          <p className="song-hero-sub">{t('songHome.heroSub')}</p>
        </div>

        {activeJourney !== null ? (
          <button
            type="button"
            className="song-continue-card"
            onMouseEnter={() => prefetchPop909Song(activeJourney.songId)}
            onClick={() =>
              go(`#/song/${normalizePop909Id(activeJourney.songId)}/${activeJourney.currentStep}`)
            }
          >
            <div className="song-continue-info">
              <span className="song-continue-kicker">{t('songHome.continueKicker')}</span>
              <span className="song-continue-title">
                {activeJourneyMeta !== null
                  ? `${activeJourneyMeta.title} · ${activeJourneyMeta.artist}`
                  : `#${normalizePop909Id(activeJourney.songId)}`}
              </span>
              <div className="song-continue-steps">
                {([1, 2, 3, 4, 5] as const).map((step) => {
                  const done = activeJourney.stepCompleted[step - 1] === true;
                  const current = activeJourney.currentStep === step;
                  return (
                    <span
                      key={step}
                      className={`song-step-pill ${done ? 'is-done' : ''} ${
                        current ? 'is-current' : ''
                      }`}
                    >
                      {t(STEP_SHORT_KEYS[step])} {done ? '✓' : ''}
                    </span>
                  );
                })}
              </div>
            </div>
            <span className="song-continue-cta">
              {t('songHome.continueBtn', { step: activeJourney.currentStep })}
            </span>
          </button>
        ) : null}

        {/* Curated 6 Starter Songs Shelf */}
        <div className="song-shelf-head">
          <span className="song-shelf-title">{t('songHome.starterTitle')}</span>
          <span className="song-shelf-sub">{t('songHome.starterSub')}</span>
        </div>

        {catalog.status !== 'ready' ? (
          <div className="tiny muted">{t('songHome.loadingCatalog')}</div>
        ) : (
          <div className="song-starter-grid">{starterSongs.map(renderSongCard)}</div>
        )}

        {/* 909-Song Instant Search & Filter */}
        <div className="song-search-box">
          <div className="song-shelf-head">
            <span className="song-shelf-title">{t('songHome.searchTitle')}</span>
          </div>
          <div className="song-search-controls">
            <input
              type="search"
              className="song-search-input"
              value={query}
              placeholder={t('songHome.searchPlaceholder')}
              onChange={(e) => {
                setQuery(e.target.value);
                setSearchLimit(SEARCH_PAGE_STEP);
              }}
            />
            <button
              type="button"
              className={`song-filter-toggle ${simpleSlowOnly ? 'is-active' : ''}`}
              onClick={() => {
                setSimpleSlowOnly((v) => !v);
                setSearchLimit(SEARCH_PAGE_STEP);
              }}
            >
              {t('songHome.filterSimpleSlow')}
            </button>
          </div>

          {catalog.status === 'ready' ? (
            filteredSongs.length === 0 ? (
              <div className="tiny muted">{t('songHome.emptySearch')}</div>
            ) : (
              <>
                <div className="song-search-grid">{visibleSearchSongs.map(renderSongCard)}</div>
                <div className="song-search-footer">
                  <span>
                    {t('songHome.showingResults', {
                      shown: visibleSearchSongs.length,
                      total: filteredSongs.length,
                    })}
                  </span>
                  {visibleSearchSongs.length < filteredSongs.length ? (
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => setSearchLimit((n) => n + SEARCH_PAGE_STEP)}
                    >
                      {t('songHome.showMore')}
                    </button>
                  ) : null}
                </div>
              </>
            )
          ) : null}
        </div>
      </section>

      {/* Secondary Section: 11 Core Skill Modules (Intact, Default Expanded) */}
      <div className="legacy-section-head">
        <div>
          <h2 className="legacy-section-title">{t('songHome.legacyTitle')}</h2>
          <div className="legacy-section-sub">{t('songHome.legacySub')}</div>
        </div>
        <button
          type="button"
          className="btn small"
          onClick={() => setLegacyExpanded((v) => !v)}
        >
          {legacyExpanded ? t('songHome.collapseLegacy') : t('songHome.expandLegacy')}
        </button>
      </div>

      {legacyExpanded ? (
        <>
          <section className="hero-row">
            <button
              type="button"
              className="card continue-card"
              style={moduleColor(recMod.color)}
              onClick={() => go(`#/practice/${rec.moduleId}/${rec.levelIdx}`)}
            >
              <div className="cc-icon">{recMod.icon}</div>
              <div className="cc-text">
                <div className="cc-kicker">{anyStarted ? t('home.continue') : t('home.startHere')}</div>
                <div className="cc-title">
                  {t(recMod.titleKey)} · {t(recLevel.nameKey)}
                </div>
                <div className="cc-sub">{t(recLevel.hintKey)}</div>
              </div>
              <Ring pct={Progress.levelProgress(rec.moduleId, rec.levelIdx)} size={48} stroke={5} />
            </button>

            {anyStarted ? (
              <button type="button" className="card daily-card" onClick={() => go('#/daily')}>
                <div className="cc-icon">⚡</div>
                <div className="cc-text">
                  <div className="cc-kicker">{t('home.daily')}</div>
                  <div className="cc-sub">{t('home.dailySub')}</div>
                </div>
              </button>
            ) : null}
          </section>

          <section className="hero-row">
            <a className="card continue-card" href="#/module/pitch">
              <div className="cc-icon">♫</div>
              <div className="cc-text">
                <div className="cc-title">{t('home.pitchCourse')}</div>
                <div className="cc-sub">{t('home.pitchCourseSub')}</div>
              </div>
            </a>
          </section>

          <section className="module-grid">
            {MODULES.map((mod) => {
              const done = Progress.moduleCompletedCount(mod.id);
              const current = Progress.currentLevelIndex(mod.id);
              return (
                <button
                  key={mod.id}
                  type="button"
                  className="card module-card"
                  style={moduleColor(mod.color)}
                  onClick={() => go(`#/module/${mod.id}`)}
                >
                  <div className="mc-head">
                    <span className="mc-icon">{mod.icon}</span>
                    <span className="mc-title">{t(mod.titleKey)}</span>
                    <span className="mc-count">
                      {done}/{mod.levels.length}
                    </span>
                  </div>
                  <div className="mc-blurb">{t(mod.blurbKey)}</div>
                  <div className="mc-dots">
                    {mod.levels.map((level, index) => {
                      let cls = 'dot';
                      if (Progress.isLevelComplete(mod.id, index)) cls += ' done';
                      else if (index === current && Progress.isLevelUnlocked(mod.id, index)) cls += ' current';
                      else if (!Progress.isLevelUnlocked(mod.id, index)) cls += ' locked';
                      return <span key={level.id} className={cls} />;
                    })}
                  </div>
                </button>
              );
            })}
          </section>
        </>
      ) : null}

      <footer className="foot">
        <span>{t('home.footer')} </span>
        <a href={UPSTREAM_URL} target="_blank" rel="noopener noreferrer">
          {UPSTREAM_NAME}
        </a>
        <span> · v{APP_VERSION}</span>
      </footer>
    </div>
  );
}
