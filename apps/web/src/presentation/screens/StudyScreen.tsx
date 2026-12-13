import { useMemo, useState, useSyncExternalStore } from 'react';
import { analyzeStudy, studyCursor, studyPatterns, studyStage, type StudyAnalysis } from '@yuegan/core';
import { useT } from '../../i18n';
import { midiEngine } from '../../infrastructure/midi/midi-engine';
import { readBook, recordTake, saveBook } from '../../infrastructure/study-progress';
import { HandFingeringDiagram } from '../components/HandFingeringDiagram';
import { TopBar } from '../components/Chrome';
import { demoTime, useStudyTake } from '../useStudyTake';
import '../../styles/study.css';

function MidiButton() {
  const t = useT();
  const midi = useSyncExternalStore(midiEngine.subscribeSnapshot, midiEngine.getSnapshot);
  const label = { connected: 'blindplay.midiConnected', idle: 'blindplay.midiConnect',
    connecting: 'blindplay.midiConnecting', denied: 'blindplay.midiDenied',
    unsupported: 'blindplay.midiUnsupported', 'no-device': 'blindplay.midiNoDevice' }[midi.status];
  return <button className="btn" disabled={['connecting','unsupported','connected'].includes(midi.status)}
    onClick={() => void midiEngine.connect()}>{t(label, { name: midi.deviceNames.join(', ') })}</button>;
}

export function StudyScreen() {
  const t = useT();
  const [book, setBook] = useState(readBook);
  const [unsaved, setUnsaved] = useState(false);
  const [lesson, setLesson] = useState(() => Math.max(0, studyPatterns.findIndex(p =>
    (book[p.id]?.due ?? Infinity) <= Date.now())));
  const pattern = studyPatterns[lesson]!;
  const record = book[pattern.id];
  const [range, setRange] = useState<[number, number] | null>(null);
  const [blind, setBlind] = useState(false);
  const [tempo, setTempo] = useState(72);
  const [report, setReport] = useState<StudyAnalysis | null>(null);
  const take = useStudyTake(!!report);
  const offset = range?.[0] ?? 0;
  const steps = useMemo(() => range ? pattern.steps.slice(...range) : pattern.steps, [pattern, range]);
  const stage = useMemo(() => studyStage(steps), [steps]);
  const cursor = studyCursor(steps, take.hits);
  const current = report?.index ?? cursor.index;
  const total = stage.steps.reduce((n,s) => n + s.notes.length, 0);
  const beat = 60000 / (range ? Math.round(tempo * 0.7) : tempo);
  const frames = useMemo(() => stage.steps.map((s,i) => ({ startMs: beat * i,
    durMs: beat * 0.87, notes: s.notes })), [stage, beat]);
  const hidden = blind && !report;
  const demo = take.playing === 'demo';

  function listen() {
    void take.play('demo', frames.flatMap(f => f.notes.map(note => ({
      midi: note.midi, at: f.startMs / 1000, dur: f.durMs / 1000,
      vel: pattern.id === 'accompaniment' && note.hand === 'L' ? 0.45 : 0.76,
    }))));
  }
  function review() {
    const result = analyzeStudy(steps, take.hits);
    setReport(result);
    if (range) return;
    const next = { ...book, [pattern.id]: recordTake(record, result.issue, result.index, blind, Date.now()) };
    setBook(next);
    setUnsaved(!saveBook(next));
  }
  function reset(nextRange = range, nextBlind = blind, nextLesson = lesson) {
    take.clear();
    setReport(null);
    setRange(nextRange);
    setBlind(nextBlind);
    setLesson(nextLesson);
  }

  return <main className="page studio">
    <TopBar />
    <div className="studio-line"><h1>{t('studio.title')}</h1><MidiButton /></div>
    <nav className="studio-lessons" aria-label={t('studio.title')}>
      {studyPatterns.map((p, i) => {
        const r = book[p.id];
        const stars = r?.stars ?? 0;
        return <button key={p.id} aria-current={i === lesson ? 'step' : undefined}
          onClick={() => { if (i !== lesson) reset(null, false, i); }}>
          <small>{t('studio.lesson', { n: i + 1 })}</small>
          <strong>{t(`studio.${p.id}`)}</strong>
          <span>{r && r.due <= Date.now() ? t('studio.due') : '★'.repeat(stars) + '☆'.repeat(3-stars)}</span>
        </button>;
      })}
    </nav>
    <section className="studio-work">
      <div className="studio-line">
        <strong>{range ? t('studio.range', {a: offset + 1, b: range[1]}) : t(`studio.${pattern.id}`)}</strong>
        <span>{t('studio.progress', {n: take.hits.length, total})}</span>
      </div>
      <p role="status">{take.playing ? t('studio.playing') : report ?
        t(`studio.${report.issue}`, { n: current + offset + 1 }) : hidden ? t('studio.blind') : t(`studio.tip.${pattern.id}`)}</p>
      {report && <div className="studio-stats">
        <span>{t('studio.summary', { n: report.correct, total, wrong: report.wrong, missing: report.missing, extra: report.extra })}</span>
        {report.steadyPct !== null && <span>{t('studio.steady', { n: report.steadyPct })}</span>}
        {report.syncMs !== null && <span>{t('studio.syncMs', { n: report.syncMs })}</span>}
      </div>}
      <div className="studio-beats">{stage.steps.map((s,i) => {
        const status = report?.statuses[i];
        const tone = status ? (status !== 'ok' ? 'miss' : i === current && report?.issue !== 'none' ? 'warn' : 'hit') :
          take.playing ? '' : i === current ? 'now' : i < current ? 'past' : '';
        return <div key={i} className={tone}>
          <small>{i + offset + 1}</small>
          {hidden ? '·' : s.notes.map(n => <b key={n.hand} className={n.hand}>{n.finger}</b>)}
        </div>;
      })}</div>
      <HandFingeringDiagram anchors={stage.anchors} handsMode={stage.handsMode} keyRange={stage.keyRange}
        tier={hidden ? 'anchor' : 'guided'} revealTarget={!hidden} handStyle="skin"
        activeStep={hidden ? null : stage.steps[current] ?? null} phraseSteps={hidden ? undefined : stage.steps}
        activeStepIndex={hidden ? null : current} matchedMidis={hidden ? [] : cursor.matched}
        isDemoPlaying={demo && !hidden} demoFrames={hidden ? undefined : frames} getDemoTimeMs={demoTime}
        onPressKey={report || take.playing ? undefined : take.press} blindNextPreview={!hidden} />
      <div className="studio-controls">
        {take.playing ? <button className="btn studio-primary" onClick={take.stop}>{t('studio.stop')}</button> : <>
          <button className={'btn' + (!take.hits.length ? ' studio-primary' : '')} onClick={listen}>▶ {t('studio.demo')}</button>
          {report ? <button className="btn" onClick={() => void take.replay()}>▶ {t('studio.mine')}</button> :
            <button className="btn studio-primary" disabled={!take.hits.length} onClick={review}>{t('studio.finish')}</button>}
          {report && !range && report.issue !== 'none' && <button className="btn studio-primary"
            onClick={() => reset([report.start, report.end], false)}>{t('studio.focus', {a: report.start+1, b: report.end})}</button>}
          {range && <button className="btn studio-primary" onClick={() => reset(null, false)}>{t('studio.whole')}</button>}
          {take.hits.length > 0 && <button className="btn" onClick={() => reset()}>{t(range ? 'studio.repeat' : 'studio.again')}</button>}
          {!range && (!take.hits.length || report) && <button className="btn" onClick={() => reset(null, !blind)}>{t(blind ? 'studio.show' : 'studio.hide')}</button>}
          {report?.issue === 'none' && !range && lesson + 1 < studyPatterns.length &&
            <button className="btn studio-primary" onClick={() => reset(null, false, lesson+1)}>{t('studio.next')}</button>}
        </>}
      </div>
      {take.failed && <p role="alert">{t('studio.error')}</p>}
      {unsaved && <p role="alert">{t('studio.unsaved')}</p>}
      <div className="studio-line studio-tools">
        <label>{t('studio.speed')} <input type="range" min={48} max={108} step={6} value={tempo}
          disabled={!!take.playing} onChange={e => setTempo(Number(e.target.value))} /> ♩ = {Math.round(60000 / beat)}</label>
        {!report && !range && record?.weak != null && <span>{t('studio.weak', {n: record.weak+1})}</span>}
      </div>
    </section>
    <footer>{t('studio.keys')}<br />{t('studio.input')}<br />{t('studio.stars')}</footer>
  </main>;
}
