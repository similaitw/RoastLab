import { useSyncExternalStore } from 'react';
import { FAULT_LABEL } from '../labels';
import { isUsbConnectSupported, usbConnectMode, type WebSerialController } from '../serial';

export function SerialBar({ serial }: { serial: WebSerialController }) {
  const snap = useSyncExternalStore(
    (cb) => serial.subscribe(cb),
    () => serial.snapshot,
  );
  const supported = isUsbConnectSupported();
  const viaWebUsb = usbConnectMode() === 'webusb';
  const connected = snap.portState === 'connected';
  const connecting = snap.portState === 'connecting';

  return (
    <div className={`serial-bar${connected ? ' is-connected' : ''}`} role="region" aria-label="ESP32 Web Serial 連線">
      <div className="serial-info">
        <strong>ESP32 USB 直連</strong>
        <span className="serial-spec">
          115200 baud · 約 500ms READ · GPIO27 BT{viaWebUsb ? ' · 手機 USB' : ''}
        </span>
        {viaWebUsb && !connected && (
          <span className="serial-hint" data-testid="serial-webusb-hint">
            手機：用 OTG 轉接頭接 ESP32，按「連接 ESP32 (USB)」後選清單裡的晶片（CH340、CP2102、CH9102 等）。清單是空的就按「列出全部 USB 裝置」。
          </span>
        )}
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
            此瀏覽器不能連 USB，請改用電腦版 Chrome / Edge，或 Android 手機的 Chrome。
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
        {viaWebUsb && !connected && (
          <button
            disabled={connecting}
            onClick={() => void serial.requestAndConnect(undefined, { allUsb: true })}
            type="button"
            data-testid="serial-all-usb-btn"
          >
            列出全部 USB 裝置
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
