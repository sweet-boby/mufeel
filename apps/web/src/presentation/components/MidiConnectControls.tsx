/**
 * 统一的 MIDI 连接控件（支持 Web Bluetooth 蓝牙 MIDI 直连与 Web MIDI USB/系统 MIDI）。
 *
 * 设计要点：
 *   - 零 CLS（Cumulative Layout Shift）：Windows 连接提示使用 `position: absolute` 悬浮气泡，
 *     展开/收起绝不撑高顶栏或推挤下方钢琴 `<canvas>`。
 *   - 所有文案均通过 `useT()` 从 i18n 字典读取。
 */

import { useEffect, useRef, useState, useSyncExternalStore, type JSX } from 'react';
import { useT } from '../../i18n';
import { midiName } from '../../i18n/domain-labels';
import { midiEngine, type MidiLastError } from '../../infrastructure/midi/midi-engine';

function errorMessageKey(err: MidiLastError): string | null {
  switch (err) {
    case 'ble-cancelled':
      return 'midi.error.bleCancelled';
    case 'ble-gatt-failed':
      return 'midi.error.bleGattFailed';
    case 'ble-unsupported':
      return 'midi.error.bleUnsupported';
    case 'midi-denied':
      return 'midi.error.midiDenied';
    default:
      return null;
  }
}

export function MidiConnectControls({
  compact = false,
  className,
}: {
  readonly compact?: boolean;
  readonly className?: string;
}): JSX.Element {
  const t = useT();
  const snap = useSyncExternalStore(midiEngine.subscribeSnapshot, midiEngine.getSnapshot);
  const [helpOpen, setHelpOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!helpOpen) {
      return;
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (wrapRef.current !== null && !wrapRef.current.contains(event.target as Node)) {
        setHelpOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setHelpOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [helpOpen]);

  const isConnected = snap.status === 'connected';
  const isConnecting = snap.status === 'connecting';
  const hasBle = snap.activeTransports.includes('ble-midi');
  const hasWebMidi = snap.activeTransports.includes('web-midi');
  const isPortLocked =
    isConnected && snap.lockedInputNames.length > 0 && snap.openInputCount === 0 && !hasBle;
  const errorKey = errorMessageKey(snap.lastError);
  const showErrorDot =
    isPortLocked ||
    snap.lastError === 'ble-gatt-failed' ||
    snap.lastError === 'ble-unsupported' ||
    snap.lastError === 'midi-denied';

  const transportLabel =
    hasBle && hasWebMidi
      ? t('midi.transport.both')
      : hasBle
        ? t('midi.transport.ble')
        : t('midi.transport.usb');

  const connectedName =
    snap.bleDeviceName ?? snap.deviceNames[0] ?? t('blindplay.midiDeviceFallback');

  const rootClass = [
    'midi-controls-wrap',
    compact ? 'is-compact' : 'is-full',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={rootClass} ref={wrapRef}>
      {isConnected ? (
        <>
          {isPortLocked ? (
            <button
              type="button"
              className="blind-midi-pill midi-pill-warn"
              onClick={() => void midiEngine.connect()}
              title={t('midi.portLockedHint')}
            >
              <span className="midi-dot" />
              <span className="midi-device-text">{t('midi.portLocked')}</span>
            </button>
          ) : (
            <div className="blind-midi-pill connected">
              <span className="midi-dot" />
              <span className="midi-device-text">{t('blindplay.midiConnected', { name: connectedName })}</span>
              <span className="midi-transport-tag">{transportLabel}</span>
            </div>
          )}
          {!isPortLocked && snap.lastNoteMidi !== null ? (
            <span
              key={snap.lastNoteSeq}
              className="midi-live-note"
              title={t('midi.liveSignal', { note: midiName(snap.lastNoteMidi) })}
            >
              ♪ {midiName(snap.lastNoteMidi)}
            </span>
          ) : null}
          {hasBle ? (
            <button
              type="button"
              className="midi-disconnect-btn"
              onClick={() => midiEngine.disconnectBluetooth()}
            >
              {t('midi.disconnect')}
            </button>
          ) : null}
          {!compact && snap.webMidiSupported ? (
            <button
              type="button"
              className="midi-usb-btn"
              onClick={() => void midiEngine.connect()}
            >
              {t('settings.midiRefresh')}
            </button>
          ) : null}
          {isPortLocked ? (
            <>
              <button
                type="button"
                className="midi-help-btn has-error"
                aria-label={t('midi.winHelpAria')}
                aria-expanded={helpOpen}
                title={t('midi.portLockedHint')}
                onClick={() => setHelpOpen((prev) => !prev)}
              >
                ?
              </button>
              {helpOpen ? (
                <div className="midi-help-popover" role="dialog" aria-label={t('midi.winGuide.title')}>
                  <div className="midi-help-title">{t('midi.portLocked')}</div>
                  <div className="midi-help-error" role="status">
                    {t('midi.portLockedHint')}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </>
      ) : (
        <>
          {snap.bleSupported ? (
            <button
              type="button"
              className="midi-ble-btn"
              disabled={isConnecting}
              onClick={() => void midiEngine.connectBluetooth()}
            >
              <span className="midi-dot" />
              {isConnecting ? t('blindplay.midiConnecting') : t('midi.bleConnect')}
            </button>
          ) : null}

          {snap.webMidiSupported ? (
            <button
              type="button"
              className="midi-usb-btn"
              disabled={isConnecting}
              onClick={() => void midiEngine.connect()}
            >
              {snap.status === 'no-device'
                ? t('blindplay.midiNoDevice')
                : snap.status === 'denied'
                  ? t('blindplay.midiDenied')
                  : t('midi.usbConnect')}
            </button>
          ) : null}

          {!snap.bleSupported && !snap.webMidiSupported ? (
            <div className="blind-midi-pill unsupported">
              <span className="midi-dot" />
              {t('blindplay.midiUnsupported')}
            </div>
          ) : null}

          <button
            type="button"
            className={showErrorDot ? 'midi-help-btn has-error' : 'midi-help-btn'}
            aria-label={t('midi.winHelpAria')}
            aria-expanded={helpOpen}
            title={errorKey !== null ? t(errorKey) : t('midi.winHelpAria')}
            onClick={() => setHelpOpen((prev) => !prev)}
          >
            ?
          </button>

          {helpOpen ? (
            <div className="midi-help-popover" role="dialog" aria-label={t('midi.winGuide.title')}>
              <div className="midi-help-title">{t('midi.winGuide.title')}</div>
              {errorKey !== null ? (
                <div className="midi-help-error" role="status">
                  {t(errorKey)}
                </div>
              ) : null}
              <ol className="midi-help-steps">
                <li>{t('midi.winGuide.step1')}</li>
                <li>{t('midi.winGuide.step2')}</li>
                <li>{t('midi.winGuide.step3')}</li>
              </ol>
              <p className="midi-help-note">{t('midi.winGuide.dawNote')}</p>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
