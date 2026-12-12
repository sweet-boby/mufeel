import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BlindPedalMode } from '../progress';
import { createPedalGestureController, type PedalAction } from './pedal-gestures';

function setup(initialMode: BlindPedalMode = 'smart') {
  let mode = initialMode;
  const actions: PedalAction[] = [];
  const ctrl = createPedalGestureController({
    getMode: () => mode,
    onAction: (action) => actions.push(action),
    setTimeoutFn: (cb, ms) => globalThis.setTimeout(cb, ms),
    clearTimeoutFn: (id) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>),
  });
  return {
    ctrl,
    actions,
    setMode: (next: BlindPedalMode) => {
      mode = next;
    },
  };
}

describe('踏板多击/长踩手势识别器', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('结算态轻踩 1 下等待连踩窗口后进入下一句', () => {
    const { ctrl, actions } = setup();
    ctrl.onPedalDown(true);
    vi.advanceTimersByTime(140);
    ctrl.onPedalUp(true);
    expect(actions).toEqual([]);

    vi.advanceTimersByTime(410);
    expect(actions).toEqual(['nextPhrase']);
  });

  it('结算态真琴慢速双踩（间隔 320ms 且第 2 脚按住 240ms）绝不误跳下一句，精准重弹本句', () => {
    const { ctrl, actions } = setup();

    // 第 1 次踩抬
    ctrl.onPedalDown(true);
    vi.advanceTimersByTime(200);
    ctrl.onPedalUp(true);

    // 320ms 后第 2 次踩下：此时必须立刻取消第 1 下的 nextPhrase 计时器
    vi.advanceTimersByTime(320);
    ctrl.onPedalDown(true);
    vi.advanceTimersByTime(240);
    expect(actions).toEqual([]);

    ctrl.onPedalUp(true);
    expect(actions).toEqual(['resetPhrase']);
  });

  it('结算态长踩踏板 550ms 立即触发重弹本句，松脚时不二次触发', () => {
    const { ctrl, actions } = setup();

    ctrl.onPedalDown(true);
    vi.advanceTimersByTime(560);
    expect(actions).toEqual(['resetPhrase']);

    ctrl.onPedalUp(true);
    vi.advanceTimersByTime(500);
    expect(actions).toEqual(['resetPhrase']);
  });

  it('弹最后一个音时踩着延音跨入结算态，随后松脚不会误触发任何动作', () => {
    const { ctrl, actions } = setup();

    ctrl.onPedalDown(false);
    ctrl.onNoteOn();
    vi.advanceTimersByTime(700);
    ctrl.onPedalUp(true);
    vi.advanceTimersByTime(500);

    expect(actions).toEqual([]);
  });

  it('作答中（smart 模式）支持单踩听当前音、双踩听当前句、长踩重弹本句，边弹边踩零误触', () => {
    const { ctrl, actions } = setup('smart');

    // 单踩 → hearNote
    ctrl.onPedalDown(false);
    vi.advanceTimersByTime(100);
    ctrl.onPedalUp(false);
    vi.advanceTimersByTime(410);
    expect(actions).toEqual(['hearNote']);

    // 双踩 → hearPhrase
    ctrl.onPedalDown(false);
    vi.advanceTimersByTime(100);
    ctrl.onPedalUp(false);
    vi.advanceTimersByTime(220);
    ctrl.onPedalDown(false);
    vi.advanceTimersByTime(120);
    ctrl.onPedalUp(false);
    vi.advanceTimersByTime(300);
    expect(actions).toEqual(['hearNote', 'hearPhrase']);

    // 长踩 550ms → resetPhrase
    ctrl.onPedalDown(false);
    vi.advanceTimersByTime(560);
    ctrl.onPedalUp(false);
    expect(actions).toEqual(['hearNote', 'hearPhrase', 'resetPhrase']);

    // 踩住期间弹琴键 → 纯延音，零误触
    ctrl.onPedalDown(false);
    ctrl.onNoteOn();
    vi.advanceTimersByTime(800);
    ctrl.onPedalUp(false);
    vi.advanceTimersByTime(500);
    expect(actions).toEqual(['hearNote', 'hearPhrase', 'resetPhrase']);
  });

  it('phrase-first 与 sustain-only 模式按预期分派', () => {
    const { ctrl, actions, setMode } = setup('phrase-first');

    ctrl.onPedalDown(false);
    ctrl.onPedalUp(false);
    vi.advanceTimersByTime(410);
    expect(actions).toEqual(['hearPhrase']);

    setMode('sustain-only');
    // sustain-only 长踩 700ms 只当延音不触发
    ctrl.onPedalDown(false);
    vi.advanceTimersByTime(700);
    ctrl.onPedalUp(false);
    vi.advanceTimersByTime(450);
    expect(actions).toEqual(['hearPhrase']);

    // sustain-only 连踩 2 下 → hearPhrase
    ctrl.onPedalDown(false);
    ctrl.onPedalUp(false);
    vi.advanceTimersByTime(180);
    ctrl.onPedalDown(false);
    ctrl.onPedalUp(false);
    vi.advanceTimersByTime(300);
    expect(actions).toEqual(['hearPhrase', 'hearPhrase']);
  });
});
