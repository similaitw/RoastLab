import type { Recorder } from '../history/useRecorder';

/** 頂列的「儲存紀錄」與「紀錄」按鈕。 */
export function RecorderControls({ recorder, onOpen }: { recorder: Recorder; onOpen: () => void }) {
  return (
    <>
      {recorder.saved ? (
        <span className="badge saved" title="本批次已存入瀏覽器">
          ✓ 已存檔
        </span>
      ) : (
        recorder.canSave && (
          <button className="ghost save-btn" onClick={recorder.save} type="button" title="把目前批次存入這個瀏覽器">
            儲存紀錄
          </button>
        )
      )}
      <button className="icon-btn" onClick={onOpen} type="button" aria-label="烘焙紀錄" title="烘焙紀錄">
        ☰
      </button>
    </>
  );
}
