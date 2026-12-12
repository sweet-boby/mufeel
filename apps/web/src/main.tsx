/**
 * 入口：读存档 → 挂载 React → 注册 Service Worker。
 *
 * 故意不用 <StrictMode>：开发模式下它会重复执行 effect，而这个应用有状态机
 * （练习会话）与音频调度，双跑会出一道题出两次、放两遍音的假象，掩盖真实问题。
 */

import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { I18nProvider } from './i18n';
import { pianoEngine } from './infrastructure/audio/piano-engine';
import { prefetchPianoSampleBytes } from './infrastructure/audio/piano-samples';
import * as Progress from './infrastructure/progress';
import './styles/global.css';
import './styles/pitch-course.css';

Progress.load();
pianoEngine.setVolume(Progress.getState().settings.volume);
prefetchPianoSampleBytes();

// 全站第一次点击或按键时静默解锁并预加载钢琴采样，从主页/模块页进任何关卡都免再点「开始」。
const warmAudioOnce = (): void => {
  window.removeEventListener('pointerdown', warmAudioOnce, true);
  window.removeEventListener('keydown', warmAudioOnce, true);
  pianoEngine.warmup();
};
window.addEventListener('pointerdown', warmAudioOnce, { capture: true, passive: true });
window.addEventListener('keydown', warmAudioOnce, { capture: true, passive: true });

const container = document.getElementById('root');
if (container === null) {
  throw new Error('找不到 #root 挂载点');
}

createRoot(container).render(
  <I18nProvider
    initialLang={Progress.getState().settings.language}
    onLangChange={(language) => Progress.updateSettings({ language })}
  >
    <App />
  </I18nProvider>,
);

// 离线支持：本地 file:// 打开时跳过。
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
      // 注册失败不影响使用，只是没有离线缓存
    });
  });
}
