/**
 * 电钢琴脚踏板多击/长踩手势识别器（纯逻辑 + 可注入时钟，零浏览器全局依赖以便 Vitest 精确测试）。
 *
 * 解决的核心痛点：
 *   1. 真琴弹簧踏板一次完整踩抬约 180..300ms，必须在「第 2 下踩下（onPedalDown）」那一刻
 *      立即取消第 1 下的单击定时器，而不是等到抬脚才取消；
 *   2. 踩下并按过任意琴键时自动退化为普通钢琴延音踏板，绝不误触发快捷翻页/重播；
 *   3. 弹完一句进入结算态（answered === true）后：
 *      - 轻踩 1 下 → 进下一句（nextPhrase）；
 *      - 连踩 2 下 或 长踩 550ms 不松 → 不进下一句，直接重新弹一遍刚才这句（resetPhrase）；
 *   4. 最后一个音踩着延音踏板跨入结算态时，随后松脚不会误触发任何动作。
 */

import type { BlindPedalMode } from '../progress';

export type PedalAction = 'hearNote' | 'hearPhrase' | 'resetPhrase' | 'nextPhrase';

export interface PedalGestureOptions {
  readonly getMode: () => BlindPedalMode;
  readonly onAction: (action: PedalAction) => void;
  readonly setTimeoutFn?: (cb: () => void, ms: number) => unknown;
  readonly clearTimeoutFn?: (id: unknown) => void;
}

export interface PedalGestureController {
  onPedalDown(answered: boolean): void;
  onPedalUp(answered: boolean): void;
  onNoteOn(): void;
  reset(): void;
  dispose(): void;
}

const HOLD_RESET_MS = 550;
const TAP_GAP_MS = 400;
const MULTI_TAP_COMMIT_MS = 280;

export function createPedalGestureController(
  options: PedalGestureOptions,
): PedalGestureController {
  const schedule: (cb: () => void, ms: number) => unknown =
    options.setTimeoutFn ?? ((cb, ms) => globalThis.setTimeout(cb, ms));
  const cancelSchedule: (id: unknown) => void =
    options.clearTimeoutFn ??
    ((id) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>));

  let pedalDown = false;
  let downAnswered = false;
  let usedSustain = false;
  let longPressFired = false;
  let tapCount = 0;
  let tapAnswered = false;
  let commitTimer: unknown = null;
  let holdTimer: unknown = null;

  const clearCommitTimer = (): void => {
    if (commitTimer !== null) {
      cancelSchedule(commitTimer);
      commitTimer = null;
    }
  };

  const clearHoldTimer = (): void => {
    if (holdTimer !== null) {
      cancelSchedule(holdTimer);
      holdTimer = null;
    }
  };

  const reset = (): void => {
    clearCommitTimer();
    clearHoldTimer();
    pedalDown = false;
    downAnswered = false;
    usedSustain = false;
    longPressFired = false;
    tapCount = 0;
    tapAnswered = false;
  };

  return {
    onPedalDown(answered: boolean): void {
      // 关键：第 2 下踩下去瞬间立即取消第 1 下的单击定时器，防止脚还没抬起就被单击抢跑
      clearCommitTimer();
      clearHoldTimer();

      if (tapCount > 0 && tapAnswered !== answered) {
        tapCount = 0;
      }

      pedalDown = true;
      downAnswered = answered;
      usedSustain = false;
      longPressFired = false;

      if (answered || options.getMode() !== 'sustain-only') {
        holdTimer = schedule(() => {
          holdTimer = null;
          if (!pedalDown || usedSustain || longPressFired) {
            return;
          }
          longPressFired = true;
          tapCount = 0;
          options.onAction('resetPhrase');
        }, HOLD_RESET_MS);
      }
    },

    onPedalUp(answered: boolean): void {
      clearHoldTimer();
      if (!pedalDown) {
        return;
      }
      pedalDown = false;

      // 长踩已触发、踩下期间弹了琴键（正常延音）、或跨入结算阶段后的残余抬脚：全部安全忽略
      if (longPressFired || usedSustain || downAnswered !== answered) {
        tapCount = 0;
        return;
      }

      clearCommitTimer();
      tapCount += 1;
      tapAnswered = answered;
      const count = tapCount;

      if (answered) {
        if (count >= 2) {
          tapCount = 0;
          options.onAction('resetPhrase');
          return;
        }
        commitTimer = schedule(() => {
          commitTimer = null;
          tapCount = 0;
          options.onAction('nextPhrase');
        }, TAP_GAP_MS);
        return;
      }

      const mode = options.getMode();
      if (mode === 'smart') {
        if (count >= 3) {
          tapCount = 0;
          options.onAction('resetPhrase');
        } else if (count === 2) {
          commitTimer = schedule(() => {
            commitTimer = null;
            tapCount = 0;
            options.onAction('hearPhrase');
          }, MULTI_TAP_COMMIT_MS);
        } else {
          commitTimer = schedule(() => {
            commitTimer = null;
            tapCount = 0;
            options.onAction('hearNote');
          }, TAP_GAP_MS);
        }
        return;
      }

      if (mode === 'phrase-first') {
        if (count >= 3) {
          tapCount = 0;
          options.onAction('resetPhrase');
        } else if (count === 2) {
          commitTimer = schedule(() => {
            commitTimer = null;
            tapCount = 0;
            options.onAction('hearNote');
          }, MULTI_TAP_COMMIT_MS);
        } else {
          commitTimer = schedule(() => {
            commitTimer = null;
            tapCount = 0;
            options.onAction('hearPhrase');
          }, TAP_GAP_MS);
        }
        return;
      }

      // sustain-only：单踩专心做延音，双踩听句，三踩听音，四踩重弹
      if (count >= 4) {
        tapCount = 0;
        options.onAction('resetPhrase');
      } else if (count === 3) {
        commitTimer = schedule(() => {
          commitTimer = null;
          tapCount = 0;
          options.onAction('hearNote');
        }, MULTI_TAP_COMMIT_MS);
      } else if (count === 2) {
        commitTimer = schedule(() => {
          commitTimer = null;
          tapCount = 0;
          options.onAction('hearPhrase');
        }, MULTI_TAP_COMMIT_MS);
      } else {
        commitTimer = schedule(() => {
          commitTimer = null;
          tapCount = 0;
        }, TAP_GAP_MS);
      }
    },

    onNoteOn(): void {
      if (pedalDown) {
        usedSustain = true;
        clearHoldTimer();
      }
      if (tapCount > 0) {
        clearCommitTimer();
        tapCount = 0;
      }
    },

    reset,

    dispose(): void {
      reset();
    },
  };
}
