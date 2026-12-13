import { useCallback, useEffect, useRef, useState } from 'react';
import { studyKeyMidi, type StudyHit } from '@yuegan/core';
import { midiEngine } from '../infrastructure/midi/midi-engine';
import { pianoEngine } from '../infrastructure/audio/piano-engine';
import type { PlaybackEvent } from '../questions/playback';

const keys = ['KeyA','KeyS','KeyD','KeyF','KeyG','KeyH','KeyJ','KeyK','KeyL','Semicolon'];
export const demoTime = (): number | null => pianoEngine.getPlaybackElapsedMs();

/** Capture note events, not microphone audio. Preserve simultaneous attacks within one React batch. */
export function useStudyTake(review: boolean) {
  const [hits, setHits] = useState<StudyHit[]>([]);
  const [playing, setPlaying] = useState<'demo' | 'mine' | null>(null);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const down = useRef(new Map<number, number>());
  const stop = useCallback(() => {
    generation.current++;
    pianoEngine.stopNow();
    setPlaying(null);
  }, []);
  useEffect(() => {
    void midiEngine.reconnectIfGranted();
    return () => { generation.current++; pianoEngine.stopNow(); };
  }, []);

  async function play(kind: 'demo' | 'mine', events: readonly PlaybackEvent[]) {
    const ticket = ++generation.current;
    setFailed(false);
    setPlaying(kind);
    try {
      pianoEngine.unlock();
      await pianoEngine.load();
      if (generation.current === ticket) await pianoEngine.playEvents(events);
    } catch {
      if (generation.current === ticket) setFailed(true);
    } finally {
      if (generation.current === ticket) setPlaying(null);
    }
  }

  const press = useCallback((midi: number, velocity?: number, held = false) => {
    if (review || playing) return;
    const ms = performance.now();
    if (held) down.current.set(midi, ms);
    if (velocity === undefined) pianoEngine.triggerNotes([midi]);
    const hit = velocity === undefined ? { midi, ms } : { midi, ms, velocity };
    setHits(prev => prev.length < 128 ? [...prev, hit] : prev);
  }, [review, playing]);

  useEffect(() => {
    function release(midi: number) {
      const start = down.current.get(midi);
      if (start === undefined || review) return;
      down.current.delete(midi);
      const durationMs = performance.now() - start;
      setHits(prev => prev.map(h => h.ms === start && h.midi === midi ? { ...h, durationMs } : h));
    }
    const unsub = midiEngine.subscribeEvents(event => {
      if (event.type === 'noteon') press(event.midi, event.velocity, true);
      if (event.type === 'noteoff') release(event.midi);
    });
    function onKey(e: KeyboardEvent) {
      const idx = keys.indexOf(e.code);
      if (idx < 0 || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      if (e.type === 'keydown') press(studyKeyMidi(idx), undefined, true);
      else release(studyKeyMidi(idx));
    }
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => {
      unsub();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, [press, review]);

  function clear() {
    stop();
    down.current.clear();
    setHits([]);
    setFailed(false);
  }
  function replay() {
    const origin = hits[0]?.ms ?? 0;
    return play('mine', hits.map(h => ({ midi: h.midi, at: (h.ms - origin) / 1000,
      dur: Math.max(0.06, (h.durationMs ?? 400) / 1000), vel: h.velocity ?? 0.75 })));
  }
  return { hits, playing, failed, press, play, replay, clear, stop };
}
