/**
 * 和弦与转换（`chordtransitions`）专项交互训练视图：
 *   1. 顶部操作台：MIDI 连接状态、POP909 曲目一键返回桥接、`就近转位连接 ★ | 纯原位对比`（实时计算比原位省跳百分比）、
 *      `双手伴奏 | 右手和弦 | 左手和弦 | 分解琶音`、12 调切换、以及三阶渐隐（`L1 识弦跟按` / `L2 看名盲按` / `L3 纯听盲按`）；
 *   2. 和弦进行流向卡片带（Progression Flow Ribbon）：点击任意和弦卡片即可跳听、单练该步转换；
 *   3. 当前和弦解剖与转换动作秘诀卡（挂载于 `<HandFingeringDiagram>` 顶部 `stageHeader`）：
 *      - 清晰展示和弦记号、完整中文/英文和弦名、级数功能与构成音；
 *      - 逐指落键胶囊图 + 经典钢琴和弦指法黄金口诀（如第一转位右手 `1-2-5`、第二转位左手 `5-2-1`）；
 *      - 相邻和弦切换秘诀：拆出 `⚓ 保留不动` 的共同音手指与 `➜ 移动手指` 的方向键距；
 *   4. 3D 骨骼逆运动学（IK）双手舞台：传入 `commonToneMidis` 点亮琥珀金 `⚓` 共同音锚点光环，支持真琴 Web MIDI、踏板、触控点击琴键与双排电脑键盘。
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type JSX,
} from 'react';
import {
  chordIndexForDrillStep,
  type BlindGuidanceTier,
  type BlindMissHint,
  type ChordPracticeHandsMode,
  type ChordVoicingStyle,
  type FingerChordAssignment,
  type FingeringRuleTag,
  type PlannedChordNode,
} from '@yuegan/core';
import { useT } from '../../i18n';
import { midiName } from '../../i18n/domain-labels';
import { pianoEngine } from '../../infrastructure/audio/piano-engine';
import { midiEngine } from '../../infrastructure/midi/midi-engine';
import { createPedalGestureController } from '../../infrastructure/midi/pedal-gestures';
import * as Progress from '../../infrastructure/progress';
import {
  formatChordNodeSymbol,
  pitchClassLabel,
} from '../../questions';
import type { ChordTransitionQuestion } from '../../questions/types';
import { go } from '../hooks';
import type { Session } from '../useSession';
import { HandFingeringDiagram, type FlashKeyFeedback } from './HandFingeringDiagram';

const VOICING_OPTIONS: readonly {
  readonly id: ChordVoicingStyle;
  readonly labelKey: string;
}[] = [
  { id: 'smooth', labelKey: 'chordtransition.voicing.smooth' },
  { id: 'root-only', labelKey: 'chordtransition.voicing.root-only' },
];

const HANDS_MODE_OPTIONS: readonly {
  readonly id: ChordPracticeHandsMode;
  readonly labelKey: string;
}[] = [
  { id: 'both-pop', labelKey: 'chordtransition.handsMode.both-pop' },
  { id: 'rh-triad', labelKey: 'chordtransition.handsMode.rh-triad' },
  { id: 'lh-triad', labelKey: 'chordtransition.handsMode.lh-triad' },
  { id: 'arpeggio', labelKey: 'chordtransition.handsMode.arpeggio' },
];

const MASTERY_TIERS: readonly {
  readonly id: Progress.ChordTransitionMasteryTier;
  readonly labelKey: string;
}[] = [
  { id: 'learn', labelKey: 'chordtransition.tier.learn' },
  { id: 'symbol', labelKey: 'chordtransition.tier.symbol' },
  { id: 'ear', labelKey: 'chordtransition.tier.ear' },
];

const ALL_KEY_ROOTS: readonly number[] = [60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71];

const LOWER_ROW_OFFSETS: Readonly<Record<string, number>> = {
  z: 0,
  s: 1,
  x: 2,
  d: 3,
  c: 4,
  v: 5,
  g: 6,
  b: 7,
  h: 8,
  n: 9,
  j: 10,
  m: 11,
  ',': 12,
  l: 13,
  '.': 14,
  ';': 15,
  '/': 16,
};

const UPPER_ROW_OFFSETS: Readonly<Record<string, number>> = {
  q: 0,
  '2': 1,
  w: 2,
  '3': 3,
  e: 4,
  r: 5,
  '5': 6,
  t: 7,
  '6': 8,
  y: 9,
  '7': 10,
  u: 11,
  i: 12,
  '9': 13,
  o: 14,
  '0': 15,
  p: 16,
  '[': 17,
  '=': 18,
};

type ShortcutAction = 'hearNote' | 'hearPhrase' | 'nextPhrase' | 'resetPhrase';

function mapMasteryToDiagramTier(tier: Progress.ChordTransitionMasteryTier): BlindGuidanceTier {
  if (tier === 'learn') return 'guided';
  // L2 与 L3 均保持 'anchor' 交互键盘底板挂载（L3 通过 revealTarget=false + isDemoPlaying=false 零剧透隐藏亮键），确保切档零高度跳变且琴键始终可点击
  return 'anchor';
}

function formatDegreeLabel(node: PlannedChordNode): string {
  if (node.accidental === 'b') return `♭${node.degree}`;
  if (node.accidental === '#') return `♯${node.degree}`;
  return String(node.degree);
}

function formatMissDirection(
  hint: BlindMissHint,
  t: ReturnType<typeof useT>,
): string {
  if (hint.targetIsBlack && !hint.playedIsBlack && Math.abs(hint.semitoneDelta) <= 2) {
    return t('blindplay.miss.needBlack');
  }
  if (!hint.targetIsBlack && hint.playedIsBlack && Math.abs(hint.semitoneDelta) <= 2) {
    return t('blindplay.miss.needWhite');
  }
  const absWhite = Math.max(1, Math.abs(hint.whiteKeyDelta));
  if (hint.semitoneDelta < 0) {
    return t('blindplay.miss.tooLow', { n: absWhite });
  }
  return t('blindplay.miss.tooHigh', { n: absWhite });
}

function formatMovingFingerSummary(
  assign: FingerChordAssignment,
  t: ReturnType<typeof useT>,
): string {
  const handLabel =
    assign.hand === 'L' ? t('blindplay.handLeftShort') : t('blindplay.handRightShort');
  const noteStr = `${midiName(assign.midi)}${assign.isBlack ? '▲' : ''}`;
  if (assign.semitoneDeltaFromPrev === null || assign.semitoneDeltaFromPrev === 0) {
    return t('chordtransition.movePress', {
      hand: handLabel,
      finger: assign.finger,
      note: noteStr,
    });
  }
  const absWhite = Math.max(
    1,
    Math.abs(assign.whiteKeyDeltaFromPrev ?? Math.round(assign.semitoneDeltaFromPrev / 2)),
  );
  const key =
    assign.semitoneDeltaFromPrev > 0
      ? 'chordtransition.moveRight'
      : 'chordtransition.moveLeft';
  return t(key, {
    hand: handLabel,
    finger: assign.finger,
    keys: absWhite,
    note: noteStr,
  });
}

export function ChordTransitionAnswer({
  session,
  question,
}: {
  session: Session;
  question: ChordTransitionQuestion;
}): JSX.Element {
  const t = useT();
  const settings = Progress.getState().settings;
  const masteryTier = settings.chordTransitionTier;
  const diagramTier = mapMasteryToDiagramTier(masteryTier);
  const stream = session.state.blindStream;
  const answered = session.state.answered;

  const midiSnapshot = useSyncExternalStore(
    (cb) => midiEngine.subscribeSnapshot(cb),
    () => midiEngine.getSnapshot(),
  );
  const isMidiConnected = midiSnapshot.status === 'connected';

  const [demoStepIdx, setDemoStepIdx] = useState<number | null>(null);
  const [flashKey, setFlashKey] = useState<FlashKeyFeedback | null>(null);
  const flashSeqRef = useRef(0);
  const pedalHeldRef = useRef(false);
  const pressedKeysRef = useRef<Map<string, number>>(new Map());
  const activeChordCardRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    void midiEngine.reconnectIfGranted();
  }, []);

  // 示范播放时按实时音频时钟追踪当前步，让和弦流向卡片与解剖卡同步跟随
  useEffect(() => {
    if (!session.state.playing) {
      setDemoStepIdx(null);
      return;
    }
    let raf = 0;
    const tick = (): void => {
      const win = question.getPlayWindow();
      if (win === null) {
        setDemoStepIdx(null);
      } else {
        const elapsed = performance.now() - win.startedAtPerfMs;
        const targetClock = win.baseStartMs + elapsed;
        let found: number | null = null;
        for (let i = win.fromStep; i < win.toStepExclusive; i += 1) {
          const tm = question.stepTimingsMs[i];
          if (tm !== undefined && targetClock >= tm.startMs && targetClock < tm.startMs + tm.durMs) {
            found = i;
            break;
          }
        }
        if (found === null && targetClock >= win.baseStartMs) {
          found = Math.max(win.fromStep, win.toStepExclusive - 1);
        }
        setDemoStepIdx((prev) => (prev === found ? prev : found));
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [question, session.state.playing]);

  const handleKeyInput = useCallback(
    (midi: number, fromMidiDevice: boolean, velocity = 92) => {
      if (answered || stream === null) return;
      const curSettings = Progress.getState().settings;
      if (!fromMidiDevice || curSettings.midiSoundMode === 'web-echo') {
        const gain = Math.max(0.28, Math.min(0.95, (velocity / 127) * 0.85));
        pianoEngine.unlock();
        pianoEngine.triggerNotes([midi], gain);
      }
      const curStep = question.plan.steps[stream.cursor];
      const isHit = curStep?.notes.some((n) => n.midi === midi) ?? false;
      flashSeqRef.current += 1;
      setFlashKey({
        midi,
        ok: isHit,
        seq: flashSeqRef.current,
        velocity,
      });
      session.pressBlindNote(midi, velocity);
    },
    [answered, question.plan.steps, session, stream],
  );

  const answeredRef = useRef(answered);
  answeredRef.current = answered;
  const overlayRef = useRef(session.state.overlay);
  overlayRef.current = session.state.overlay;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const handleKeyInputRef = useRef(handleKeyInput);
  handleKeyInputRef.current = handleKeyInput;

  // Web MIDI 真琴输入 + 延音踏板快捷操作
  useEffect(() => {
    const runAction = (action: ShortcutAction): void => {
      const s = sessionRef.current;
      if (action === 'hearNote') s.hearCurrentChord();
      else if (action === 'hearPhrase') s.playFullChordDemo(0);
      else if (action === 'nextPhrase') {
        if (answeredRef.current) s.next();
        else s.hearCurrentChord();
      } else {
        s.resetBlindPhrase();
      }
    };

    const pedalCtrl = createPedalGestureController({
      getMode: () => Progress.getState().settings.blindPedalMode,
      onAction: runAction,
    });

    const unsub = midiEngine.subscribeEvents((event) => {
      if (overlayRef.current !== 'none') return;
      if (event.type === 'pedal-down') {
        pedalHeldRef.current = true;
        pedalCtrl.onPedalDown(answeredRef.current);
        return;
      }
      if (event.type === 'pedal-up') {
        pedalHeldRef.current = false;
        pedalCtrl.onPedalUp(answeredRef.current);
        return;
      }
      if (event.type === 'noteoff') {
        sessionRef.current.releaseBlindNote(event.midi, pedalHeldRef.current);
        return;
      }
      if (event.type !== 'noteon') return;

      const st = sessionRef.current.state.blindStream;
      if (event.velocity > 0 && event.velocity <= 14 && st !== null && !st.completed) {
        const curTargets = st.steps[st.cursor]?.notes ?? [];
        if (!curTargets.some((n) => n.midi === event.midi)) {
          return;
        }
      }

      pedalCtrl.onNoteOn();
      handleKeyInputRef.current(event.midi, true, event.velocity);
    });

    return () => {
      unsub();
      pedalCtrl.dispose();
    };
  }, []);

  const isDemoPlaying = session.state.playing && demoStepIdx !== null;
  const cursorStep = stream?.cursor ?? 0;
  const visualStepIndex = isDemoPlaying
    ? demoStepIdx
    : Math.min(cursorStep, Math.max(0, question.plan.steps.length - 1));
  const visualStep = question.plan.steps[visualStepIndex] ?? null;

  const activeChordIdx = useMemo(
    () => chordIndexForDrillStep(question.plan, visualStepIndex),
    [question.plan, visualStepIndex],
  );
  const cursorChordIdx = useMemo(
    () => chordIndexForDrillStep(question.plan, cursorStep),
    [cursorStep, question.plan],
  );

  const activeNode = question.plan.chords[activeChordIdx] ?? null;
  const prevNode = activeChordIdx > 0 ? (question.plan.chords[activeChordIdx - 1] ?? null) : null;

  useEffect(() => {
    activeChordCardRef.current?.scrollIntoView({
      block: 'nearest',
      inline: 'center',
      behavior: 'smooth',
    });
  }, [activeChordIdx]);

  // 电脑双排键盘弹奏与快捷键
  useEffect(() => {
    const onKeydown = (event: KeyboardEvent): void => {
      if (session.state.overlay !== 'none') return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      const target = event.target as HTMLElement | null;
      if (
        target !== null &&
        (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')
      ) {
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        session.resetBlindPhrase();
        return;
      }
      if (event.key === 'Backspace') {
        event.preventDefault();
        session.undoBlindNote();
        return;
      }
      if (event.key === 'Enter' && answered) {
        event.preventDefault();
        session.next();
        return;
      }
      if (event.key === ' ') {
        event.preventDefault();
        if (answered) {
          session.next();
        } else {
          session.hearCurrentChord();
        }
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        session.hearCurrentChord();
        return;
      }
      if (event.key === 'ArrowRight' || event.key === 'Tab') {
        event.preventDefault();
        if (answered) {
          session.next();
        } else {
          const nextIdx = (cursorChordIdx + 1) % Math.max(1, question.plan.chords.length);
          session.jumpToChordIndex(nextIdx);
        }
        return;
      }
      if (event.key === 'ArrowLeft' && !answered) {
        event.preventDefault();
        const total = Math.max(1, question.plan.chords.length);
        const prevIdx = (cursorChordIdx - 1 + total) % total;
        session.jumpToChordIndex(prevIdx);
        return;
      }

      const curSettings = Progress.getState().settings;
      if (answered || (isMidiConnected && !curSettings.blindQwertyPianoWhenMidi)) {
        if (event.key.toLowerCase() === 'r') {
          event.preventDefault();
          session.hearCurrentChord();
        }
        return;
      }

      const key = event.key.toLowerCase();
      const lhAnchor = question.plan.anchors.find((a) => a.hand === 'L');
      const rhAnchor = question.plan.anchors.find((a) => a.hand === 'R');
      const singleBaseC =
        Math.floor(((rhAnchor ?? lhAnchor)?.rootMidi ?? 60) / 12) * 12;
      const lowerBaseC =
        question.hands === 'both' && lhAnchor !== undefined
          ? Math.floor(lhAnchor.rootMidi / 12) * 12
          : singleBaseC;
      const upperBaseC =
        question.hands === 'both' && rhAnchor !== undefined
          ? Math.floor(rhAnchor.rootMidi / 12) * 12
          : singleBaseC + 12;

      const lowerOffset = LOWER_ROW_OFFSETS[key];
      if (lowerOffset !== undefined) {
        event.preventDefault();
        const midi = lowerBaseC + lowerOffset;
        pressedKeysRef.current.set(key, midi);
        handleKeyInput(midi, false, 90);
        return;
      }
      const upperOffset = UPPER_ROW_OFFSETS[key];
      if (upperOffset !== undefined) {
        event.preventDefault();
        const midi = upperBaseC + upperOffset;
        pressedKeysRef.current.set(key, midi);
        handleKeyInput(midi, false, 90);
      }
    };

    const onKeyup = (event: KeyboardEvent): void => {
      const key = event.key.toLowerCase();
      const midi = pressedKeysRef.current.get(key);
      if (midi !== undefined) {
        pressedKeysRef.current.delete(key);
        sessionRef.current.releaseBlindNote(midi, false);
      }
    };

    document.addEventListener('keydown', onKeydown);
    document.addEventListener('keyup', onKeyup);
    return () => {
      document.removeEventListener('keydown', onKeydown);
      document.removeEventListener('keyup', onKeyup);
    };
  }, [
    answered,
    cursorChordIdx,
    handleKeyInput,
    isMidiConnected,
    question.hands,
    question.plan.anchors,
    question.plan.chords.length,
    session,
  ]);

  const handleCanvasPress = useCallback(
    (midi: number) => handleKeyInputRef.current(midi, false, 92),
    [],
  );

  const midiBadge = useMemo(() => {
    if (midiSnapshot.status === 'connected') {
      const name = midiSnapshot.deviceNames[0] ?? t('blindplay.midiDeviceFallback');
      return { cls: 'connected', text: t('blindplay.midiConnected', { name }), clickable: false };
    }
    if (midiSnapshot.status === 'connecting') {
      return { cls: 'connecting', text: t('blindplay.midiConnecting'), clickable: false };
    }
    if (midiSnapshot.status === 'unsupported') {
      return { cls: 'unsupported', text: t('blindplay.midiUnsupported'), clickable: false };
    }
    if (midiSnapshot.status === 'denied') {
      return { cls: 'warn', text: t('blindplay.midiDenied'), clickable: true };
    }
    if (midiSnapshot.status === 'no-device') {
      return { cls: 'warn', text: t('blindplay.midiNoDevice'), clickable: true };
    }
    return { cls: 'idle', text: t('blindplay.midiConnect'), clickable: true };
  }, [midiSnapshot.deviceNames, midiSnapshot.status, t]);

  const savingsPct = useMemo(() => {
    const rootDist = question.plan.rootOnlyVoiceDistance;
    const curDist = question.plan.totalVoiceDistance;
    if (question.voicingStyle !== 'smooth' || rootDist <= 0 || curDist >= rootDist) {
      return 0;
    }
    return Math.round(((rootDist - curDist) / rootDist) * 100);
  }, [
    question.plan.rootOnlyVoiceDistance,
    question.plan.totalVoiceDistance,
    question.voicingStyle,
  ]);

  const cursorMistakes = stream?.mistakesByStep[cursorStep]?.length ?? 0;
  // L2 看名盲按切忌随示范音频播停而反复展开/折叠指法行；仅在 L1 或 L2 同一处连错 >= 2 次救济时揭晓完整指法
  const showFullAnatomy =
    masteryTier === 'learn' ||
    (masteryTier === 'symbol' && cursorMistakes >= 2);
  const revealDiagramTarget =
    masteryTier === 'learn' ||
    (masteryTier === 'symbol' && cursorMistakes >= 2);
  const diagramDemoPlaying = masteryTier === 'learn' ? isDemoPlaying : false;

  const matchedSet = useMemo(
    () => new Set<number>(stream?.currentMatchedMidis ?? []),
    [stream?.currentMatchedMidis],
  );

  const inlineMissText = useMemo(() => {
    if (
      answered ||
      stream === null ||
      stream.lastOutcome !== 'miss' ||
      stream.lastMissHint === null
    ) {
      return null;
    }
    return `${formatMissDirection(stream.lastMissHint, t)} · ${t('blindplay.metricMistakes', {
      n: stream.totalMistakes,
    })}`;
  }, [answered, stream, t]);

  const stageHeaderNode = useMemo(() => {
    if (answered || activeNode === null) {
      return null;
    }
    const isEarMode = masteryTier === 'ear';
    const sym = formatChordNodeSymbol(activeNode, question.keyRoot);
    const rootLabel = pitchClassLabel(activeNode.rootPc, question.keyRoot);
    const qualityFull = t(`chordtransition.qualityFull.${activeNode.quality}`);
    const invLabel = t(`chordtransition.inv.${activeNode.inversion}`);
    const degLabel = formatDegreeLabel(activeNode);
    const fnLabel = t(`blindplay.coach.fn.${activeNode.functionTag}`);

    const allAssignments = [...activeNode.lhAssignments, ...activeNode.rhAssignments];
    const constituentRawMidis =
      activeNode.rhAssignments.length > 0
        ? activeNode.rhAssignments.map((a) => a.midi)
        : [...activeNode.shapeMidis];
    const constituentDisplay = constituentRawMidis.map((midi) =>
      showFullAnatomy || (!isDemoPlaying && matchedSet.has(midi)) ? midiName(midi) : '?',
    );

    const rhRule: FingeringRuleTag | undefined = activeNode.fingeringRules.find(
      (r) => r.hand === 'R',
    );
    const lhRule: FingeringRuleTag | undefined = activeNode.fingeringRules.find(
      (r) => r.hand === 'L',
    );
    const primaryRule =
      question.hands === 'lh' ? (lhRule ?? rhRule) : (rhRule ?? lhRule);

    const commonFingers = allAssignments.filter((a) => a.isCommonTone);
    const movingFingers = allAssignments.filter((a) => !a.isCommonTone);
    const prevSym =
      prevNode !== null ? formatChordNodeSymbol(prevNode, question.keyRoot) : null;

    const renderFingerPill = (a: FingerChordAssignment): JSX.Element => {
      const handShort =
        a.hand === 'L' ? t('blindplay.handLeftShort') : t('blindplay.handRightShort');
      const roleShort = t(`chordtransition.toneRole.${a.chordToneRole}`);
      const isHit = !isDemoPlaying && matchedSet.has(a.midi);
      const revealThisNote = showFullAnatomy || isHit;
      const cls = ['cac-finger-pill', a.hand === 'L' ? 'is-lh' : 'is-rh'];
      if (!revealThisNote) cls.push('is-masked');
      if (showFullAnatomy && a.isCommonTone && activeChordIdx > 0) cls.push('is-anchor');
      if (isHit) cls.push('is-hit');
      return (
        <span key={`${a.hand}-${a.finger}-${a.midi}`} className={cls.join(' ')}>
          <strong>
            {handShort}
            {isEarMode && !isHit ? '?' : a.finger}
          </strong>
          <span className="cac-fp-arrow">→</span>
          <span className="cac-fp-note">
            {revealThisNote ? `${midiName(a.midi)}${a.isBlack ? '▲' : ''}` : '?'}
          </span>
          {revealThisNote ? <span className="cac-fp-role">({roleShort})</span> : null}
          {showFullAnatomy && a.isCommonTone && activeChordIdx > 0 ? (
            <span className="cac-fp-anchor" title={t('chordtransition.anchorTitle')}>
              ⚓
            </span>
          ) : null}
        </span>
      );
    };

    const curStepNotesCount = visualStep?.notes.length ?? 0;
    const curMatchedCount = stream?.currentMatchedMidis.length ?? 0;

    return (
      <div className="chord-anatomy-card" role="region" aria-label={t('chordtransition.anatomyAria')}>
        {/* 第 1 行（恒定单行高度）：和弦身份/级数 + 内联错音方向徽章 + 构成音（L2/L3 遮罩为 ?） */}
        <div className="cac-top-row">
          <div className="cac-identity">
            <span className="cac-symbol">
              {isEarMode ? `? #${activeChordIdx + 1}` : sym}
            </span>
            <span className="cac-fullname">
              {isEarMode
                ? t('chordtransition.earMaskedTitle', {
                    n: activeChordIdx + 1,
                    total: question.plan.chords.length,
                  })
                : t('chordtransition.fullTitle', {
                    root: rootLabel,
                    quality: qualityFull,
                    inv: invLabel,
                  })}
            </span>
            <span className="cac-degree-pill">
              {isEarMode
                ? t('chordtransition.earBadge')
                : t('chordtransition.degreeBadge', {
                    deg: degLabel,
                    numeral: activeNode.numeral,
                    fn: fnLabel,
                  })}
            </span>
          </div>

          <div className="cac-notes-summary">
            {inlineMissText !== null ? (
              <span className="cac-inline-miss" role="status" aria-live="polite">
                {inlineMissText}
              </span>
            ) : null}
            <span className="cac-notes-label">{t('chordtransition.constituentNotes')}</span>
            <strong className="cac-notes-list">{constituentDisplay.join(' · ')}</strong>
            {question.handsMode === 'arpeggio' ? (
              <span className="cac-step-progress">
                {t('chordtransition.arpStepProgress', {
                  cur: Math.min(
                    activeNode.endStep - activeNode.startStep,
                    Math.max(1, visualStepIndex - activeNode.startStep + 1),
                  ),
                  total: Math.max(1, activeNode.endStep - activeNode.startStep),
                })}
              </span>
            ) : curMatchedCount > 0 && curStepNotesCount > 1 ? (
              <span className="cac-step-progress">
                {curMatchedCount}/{curStepNotesCount}
              </span>
            ) : null}
          </div>
        </div>

        {/* 第 2 行（恒定单行高度）：逐指落键胶囊（L2/L3 原地遮罩为 ?，按中即亮） + 指法口诀/盲按提示 */}
        <div className="cac-fingers-row">
          {activeNode.lhAssignments.length > 0 ? (
            <div className="cac-hand-group">
              <span className="cac-hand-tag is-lh">{t('blindplay.handLeft')}</span>
              <div className="cac-pill-list">
                {activeNode.lhAssignments.map(renderFingerPill)}
              </div>
            </div>
          ) : null}

          {activeNode.rhAssignments.length > 0 ? (
            <div className="cac-hand-group">
              <span className="cac-hand-tag is-rh">{t('blindplay.handRight')}</span>
              <div className="cac-pill-list">
                {activeNode.rhAssignments.map(renderFingerPill)}
              </div>
            </div>
          ) : null}

          <div className="cac-rule-badge">
            {showFullAnatomy && primaryRule !== undefined
              ? `💡 ${t(`chordtransition.rule.${primaryRule.reasonTag}`)}`
              : isEarMode
                ? `🎧 ${t('chordtransition.earBlindTipShort')}`
                : `💡 ${t('chordtransition.symbolBlindTip')}`}
          </div>
        </div>

        {/* 第 3 行（恒定单行高度）：首和弦定位提示 / 相邻和弦共同音锚点与移动秘诀（绝不卸载跳高） */}
        <div className="cac-transition-row">
          {activeChordIdx === 0 || prevSym === null ? (
            <span className="cac-trans-opening">
              🎯 {t('chordtransition.openingAnchorTip')}
            </span>
          ) : showFullAnatomy ? (
            <>
              <span className="cac-trans-title">
                🔄 {t('chordtransition.transitionFromTo', { from: prevSym, to: sym })}
              </span>
              {commonFingers.length > 0 ? (
                <span className="cac-trans-anchor">
                  ⚓{' '}
                  {t('chordtransition.keepAnchors', {
                    list: commonFingers
                      .map((a) => {
                        const h =
                          a.hand === 'L'
                            ? t('blindplay.handLeftShort')
                            : t('blindplay.handRightShort');
                        return t('chordtransition.anchorItem', {
                          hand: h,
                          finger: a.finger,
                          note: midiName(a.midi),
                        });
                      })
                      .join(' · '),
                  })}
                </span>
              ) : (
                <span className="cac-trans-no-anchor">
                  ⇄ {t('chordtransition.noCommonTone')}
                </span>
              )}
              {movingFingers.length > 0 ? (
                <span className="cac-trans-move">
                  ➜{' '}
                  {movingFingers
                    .map((a) => formatMovingFingerSummary(a, t))
                    .join(' · ')}
                </span>
              ) : null}
            </>
          ) : isEarMode ? (
            <span className="cac-trans-opening">
              🔄{' '}
              {t('chordtransition.maskedSwitchEar', {
                from: activeChordIdx,
                to: activeChordIdx + 1,
              })}
            </span>
          ) : (
            <span className="cac-trans-opening">
              🔄{' '}
              {t('chordtransition.maskedSwitchSymbol', {
                from: prevSym,
                to: sym,
              })}
            </span>
          )}
        </div>
      </div>
    );
  }, [
    activeChordIdx,
    activeNode,
    answered,
    inlineMissText,
    isDemoPlaying,
    masteryTier,
    matchedSet,
    prevNode,
    question.hands,
    question.handsMode,
    question.keyRoot,
    question.plan.chords.length,
    showFullAnatomy,
    stream?.currentMatchedMidis.length,
    t,
    visualStep?.notes.length,
    visualStepIndex,
  ]);

  const activeAnchors = useMemo(
    () =>
      question.plan.anchors.filter(
        (a) =>
          question.hands === 'both' ||
          (question.hands === 'rh' ? a.hand === 'R' : a.hand === 'L'),
      ),
    [question.hands, question.plan.anchors],
  );

  return (
    <div className="blind-wrap chord-trainer-wrap">
      {/* 顶部控制栏：曲目返回桥接 + MIDI 状态 + 转位连接省跳徽章 + 织体/12调/三阶切换 */}
      <div className="blind-hud-card chord-hud-card">
        <div className="blind-hud-top">
          <div className="blind-hud-left">
            {question.backBridge !== undefined ? (
              <button
                type="button"
                className="btn small chord-back-song-btn"
                onClick={() => go(question.backBridge!.backHash)}
              >
                ← {t('chordtransition.backToSong', { title: question.backBridge.songTitle })}
              </button>
            ) : null}

            {midiBadge.clickable ? (
              <button
                type="button"
                className={`blind-midi-pill ${midiBadge.cls}`}
                onClick={() => void midiEngine.connect()}
              >
                <span className="midi-dot" />
                {midiBadge.text}
              </button>
            ) : (
              <div className={`blind-midi-pill ${midiBadge.cls}`}>
                <span className="midi-dot" />
                {midiBadge.text}
              </div>
            )}

            {savingsPct > 0 ? (
              <span
                className="chord-savings-badge"
                title={t('chordtransition.savingsTooltip', {
                  smooth: question.plan.totalVoiceDistance,
                  root: question.plan.rootOnlyVoiceDistance,
                })}
              >
                ✨ {t('chordtransition.savingsBadge', { pct: savingsPct })}
              </span>
            ) : question.voicingStyle === 'root-only' &&
              question.plan.totalVoiceDistance > 0 ? (
              <span className="chord-rootonly-badge">
                {t('chordtransition.rootOnlyDistanceBadge', {
                  n: question.plan.totalVoiceDistance,
                })}
              </span>
            ) : null}
          </div>

          <div className="blind-hud-controls">
            <div className="blind-seg" role="group" aria-label={t('chordtransition.voicingAria')}>
              {VOICING_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={
                    question.voicingStyle === opt.id ? 'blind-seg-btn active' : 'blind-seg-btn'
                  }
                  onClick={() => session.setChordVoicingStyle(opt.id)}
                >
                  {opt.id === 'smooth' ? `★ ${t(opt.labelKey)}` : t(opt.labelKey)}
                </button>
              ))}
            </div>

            <div className="blind-seg" role="group" aria-label={t('chordtransition.handsModeAria')}>
              {HANDS_MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={
                    question.handsMode === opt.id ? 'blind-seg-btn active' : 'blind-seg-btn'
                  }
                  onClick={() => session.setChordHandsMode(opt.id)}
                >
                  {t(opt.labelKey)}
                </button>
              ))}
            </div>

            <select
              className="blind-select"
              value={question.keyRoot}
              aria-label={t('chordtransition.keySelectAria')}
              onChange={(ev) => session.setChordKeyRoot(Number(ev.target.value))}
            >
              {ALL_KEY_ROOTS.map((midi) => (
                <option key={midi} value={midi}>
                  {t('chordtransition.keyOption', {
                    key: pitchClassLabel(midi % 12, midi),
                  })}
                </option>
              ))}
            </select>

            <div className="blind-seg" role="group" aria-label={t('chordtransition.tierAria')}>
              {MASTERY_TIERS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={
                    masteryTier === item.id ? 'blind-seg-btn active' : 'blind-seg-btn'
                  }
                  onClick={() => session.setChordMasteryTier(item.id)}
                >
                  {t(item.labelKey)}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 和弦进行流向卡片带（Progression Flow Ribbon）：直观串起整组和弦及转位切换 */}
        <div className="chord-flow-ribbon" role="list" aria-label={t('chordtransition.ribbonAria')}>
          {question.plan.chords.map((node, idx) => {
            const isDone =
              answered || (stream !== null && stream.cursor >= node.endStep);
            const isActive = !answered && idx === activeChordIdx;
            const hideTruth = !answered && masteryTier === 'ear' && !isDone;
            const sym = formatChordNodeSymbol(node, question.keyRoot);
            const degLabel = formatDegreeLabel(node);
            const invShort = t(`chordtransition.invShort.${node.inversion}`);

            const cls = ['chord-flow-card'];
            if (isActive) cls.push('is-active');
            if (isDone) cls.push('is-done');
            if (isDemoPlaying && idx === activeChordIdx) cls.push('is-demo');

            return (
              <div key={`${idx}-${node.rootPc}-${node.inversion}`} className="chord-flow-item" role="listitem">
                {idx > 0 ? <span className="chord-flow-arrow" aria-hidden="true">→</span> : null}
                <button
                  ref={isActive ? activeChordCardRef : null}
                  type="button"
                  className={cls.join(' ')}
                  onClick={() => session.jumpToChordIndex(idx)}
                >
                  <div className="cfc-top">
                    <span className="cfc-idx">{idx + 1}</span>
                    <strong className="cfc-sym">{hideTruth ? '?' : sym}</strong>
                    {isDone ? <span className="cfc-check">✓</span> : null}
                  </div>
                  <div className="cfc-sub">
                    {hideTruth ? (
                      <span>{t('chordtransition.earMysterySub')}</span>
                    ) : (
                      <>
                        <span>
                          {t('chordtransition.cardDeg', {
                            deg: degLabel,
                            numeral: node.numeral,
                          })}
                        </span>
                        <span className="cfc-inv">{invShort}</span>
                        {idx > 0 && node.commonToneMidis.length > 0 && masteryTier === 'learn' ? (
                          <span className="cfc-anchor-count">
                            ⚓×{node.commonToneMidis.length}
                          </span>
                        ) : null}
                      </>
                    )}
                  </div>
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* 3D 骨骼逆运动学双手钢琴舞台（带共同音琥珀金 ⚓ 锚点光环，全梯度恒定高度无跳变） */}
      {!answered ? (
        <HandFingeringDiagram
          anchors={activeAnchors}
          keyRange={question.plan.keyRange}
          handsMode={question.hands}
          activeStep={visualStep}
          phraseSteps={question.plan.steps}
          activeStepIndex={visualStepIndex}
          isDemoPlaying={diagramDemoPlaying}
          matchedMidis={stream?.currentMatchedMidis ?? []}
          flashKey={flashKey}
          tier={diagramTier}
          handStyle={settings.handStyle}
          handOpacity={settings.handOpacity}
          handScale={settings.handScale}
          fingerSpread={settings.fingerSpread}
          stageZoom={settings.stageZoom}
          blindNextPreview={settings.blindNextPreview}
          revealTarget={revealDiagramTarget}
          stageHeader={stageHeaderNode}
          commonToneMidis={
            showFullAnatomy && activeChordIdx > 0 && activeNode !== null
              ? activeNode.commonToneMidis
              : undefined
          }
          demoFrames={question.getDemoFrames()}
          getDemoTimeMs={question.getDemoElapsedMs}
          onPressKey={handleCanvasPress}
        />
      ) : null}

      {/* 底部高频快捷动作栏 */}
      {!answered ? (
        <div className="blind-actions-row">
          <button
            type="button"
            className="btn small"
            onClick={() => session.hearCurrentChord()}
          >
            <span>🔊 {t('chordtransition.hearCurrentChord')}</span>
            <kbd className="blind-kbd">R / Space</kbd>
          </button>

          <button
            type="button"
            className={`btn small ${session.state.playing ? 'active' : ''}`}
            onClick={() => session.playFullChordDemo(0)}
          >
            <span>
              {session.state.playing
                ? `⏹ ${t('blindplay.stopDemo')}`
                : `▶ ${t('chordtransition.playFullProgression')}`}
            </span>
          </button>

          <button
            type="button"
            className="btn small"
            onClick={session.resetBlindPhrase}
          >
            <span>↺ {t('chordtransition.resetProgression')}</span>
            <kbd className="blind-kbd">Esc</kbd>
          </button>

          <button
            type="button"
            className="btn small"
            onClick={() =>
              session.setChordVoicingStyle(
                question.voicingStyle === 'smooth' ? 'root-only' : 'smooth',
              )
            }
          >
            <span>
              ⚖{' '}
              {question.voicingStyle === 'smooth'
                ? t('chordtransition.compareWithRoot')
                : t('chordtransition.switchToSmooth')}
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function ChordTransitionFeedback({
  session,
  question,
}: {
  session: Session;
  question: ChordTransitionQuestion;
}): JSX.Element {
  const t = useT();
  const summary = session.state.blindSummary;
  if (summary === null) return <></>;

  return (
    <div className="chord-feedback-wrap">
      <div className="fb-detail">
        {t('chordtransition.feedbackSummary', {
          acc: summary.firstTryAccuracyPct,
          mistakes: summary.totalMistakes,
          smoothDist: question.plan.totalVoiceDistance,
          rootDist: question.plan.rootOnlyVoiceDistance,
        })}
      </div>

      <div className="chord-recap-grid">
        {question.plan.chords.map((node, idx) => {
          const sym = formatChordNodeSymbol(node, question.keyRoot);
          const invLabel = t(`chordtransition.invShort.${node.inversion}`);
          const notes =
            node.rhAssignments.length > 0
              ? node.rhAssignments.map((a) => `${a.finger}:${midiName(a.midi)}`).join(' ')
              : node.lhAssignments.map((a) => `${a.finger}:${midiName(a.midi)}`).join(' ');
          return (
            <button
              key={`${idx}-${sym}`}
              type="button"
              className="chord-recap-chip"
              onClick={() => void question.playCurrentChord(idx)}
            >
              <strong>
                {idx + 1}. {sym}
              </strong>
              <span className="tiny muted">{invLabel}</span>
              <span className="crc-notes">{notes}</span>
            </button>
          );
        })}
      </div>

      <div className="fb-compare">
        <button
          type="button"
          className="btn small"
          onClick={() => session.playFullChordDemo(0)}
        >
          ▶ {t('chordtransition.playFullProgression')}
        </button>
        {question.backBridge !== undefined ? (
          <button
            type="button"
            className="btn small"
            onClick={() => go(question.backBridge!.backHash)}
          >
            ← {t('chordtransition.backToSong', { title: question.backBridge.songTitle })}
          </button>
        ) : null}
      </div>
    </div>
  );
}
