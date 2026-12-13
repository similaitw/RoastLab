import { useSyncExternalStore } from 'react';
import { FAULT_LABEL } from '../labels';
import { isWebSerialSupported, type WebSerialController } from '../serial';

export function SerialBar({ serial }: { serial: WebSerialController }) {
  const snap = useSyncExternalStore(
    (cb) => serial.subscribe(cb),
    () => serial.snapshot,
  );
  const supported = isWebSerialSupported();
  const connected = snap.portState === 'connected';
  const connecting = snap.portState === 'connecting';

  return (
    <div className="serial-bar" role="region" aria-label="ESP32 Web Serial 連線">
      <div className="serial-info">
        <strong>ESP32 USB 直連</strong>
        <span className="serial-spec">115200 baud · 約 500ms READ · GPIO27 BT</span>
        {connected && (
          <span className="serial-fw" data-testid="serial-fw">
            {snap.phase === 'settling' && '等待 ESP32 重新開機…'}
            {snap.phase === 'handshaking' && '確認韌體版本與單位…'}
            {snap.phase === 'polling' &&
              (snap.firmwareVersion ? `韌體 V${snap.firmwareVersion}` : '韌體版本未知') +
                (snap.unitsConfirmed ? ' · °C 已確認' : '')}
          </span>
        )}
        {connected && snap.phase === 'polling' && (
          <span className="serial-live">
            探棒即時：
            {snap.liveFault ? (
              <b className="danger-text">{FAULT_LABEL[snap.liveFault]}</b>
            ) : (
              <b>{snap.liveBt === null ? '讀取中…' : `${snap.liveBt.toFixed(2)} °C`}</b>
            )}
            {snap.lastRawLine && <code title="V0.4 韌體原始回傳">{snap.lastRawLine}</code>}
          </span>
        )}
        {!supported && (
          <span className="warn-text">
            此瀏覽器不支援 Web Serial，請改用電腦版 Chrome / Edge 開啟。
          </span>
        )}
        {connected && snap.warnText && (
          <span className="warn-text" data-testid="serial-warn">
            {snap.warnText}
          </span>
        )}
        {snap.errorText && <span className="danger-text">{snap.errorText}</span>}
      </div>
      <div className="serial-actions">
        {connected ? (
          <button onClick={() => void serial.disconnectPort()} type="button">
            中斷 USB
          </button>
        ) : (
          <button
            className="primary"
            disabled={!supported || connecting}
            onClick={() => void serial.requestAndConnect()}
            type="button"
            data-testid="serial-connect-btn"
          >
            {connecting ? '開啟序列埠中…' : '連接 ESP32 (USB)'}
          </button>
        )}
        {!connected && (
          <a className="ghost-link" href="?demo">
            模擬展示
          </a>
        )}
      </div>
    </div>
  );
}
