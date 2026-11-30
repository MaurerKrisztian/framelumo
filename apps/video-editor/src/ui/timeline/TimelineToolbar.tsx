import {
  ArrowLeftToLine,
  ArrowRightToLine,
  BetweenHorizontalStart,
  Bookmark,
  Crop,
  Expand,
  Magnet,
  Minus,
  Plus,
  Scissors,
  SquareSplitHorizontal,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import {
  addMarker,
  addTextClip,
  clearRange,
  deleteRange,
  deleteSelection,
  keepOnlyRange,
  setRangePoint,
  splitAtPlayhead,
  trimToPlayhead,
  zoomBy,
  zoomToFit,
} from '../../state/actions';
import { MAX_PPS, MIN_PPS, useEditor } from '../../state/store';
import { formatTime } from '../../core/time';
import { IconButton } from '../common/controls';

export function TimelineToolbar() {
  const selection = useEditor((s) => s.selection);
  const snapping = useEditor((s) => s.snapping);
  const range = useEditor((s) => s.range);
  const pps = useEditor((s) => s.pps);
  const set = useEditor((s) => s.set);
  const setPps = useEditor((s) => s.setPps);
  const hasSel = selection.length > 0;
  // Log scale slider.
  const toSlider = (v: number) => Math.log(v / MIN_PPS) / Math.log(MAX_PPS / MIN_PPS);
  const fromSlider = (s: number) => MIN_PPS * Math.pow(MAX_PPS / MIN_PPS, s);
  return (
    <div className="tl-toolbar">
      <IconButton icon={<Scissors size={16} />} title="Split at playhead (S)" onClick={splitAtPlayhead} />
      <IconButton icon={<ArrowLeftToLine size={16} />} title="Trim start to playhead (Q)" onClick={() => trimToPlayhead('start')} />
      <IconButton icon={<ArrowRightToLine size={16} />} title="Trim end to playhead (W)" onClick={() => trimToPlayhead('end')} />
      <IconButton icon={<Trash2 size={16} />} title="Delete selected (Del)" disabled={!hasSel} onClick={() => deleteSelection(false)} />
      <IconButton
        icon={<BetweenHorizontalStart size={16} />}
        title="Delete selected and close the gap (Shift+Del)"
        disabled={!hasSel}
        onClick={() => deleteSelection(true)}
      />
      <span className="sep" />
      <IconButton icon={<Type size={16} />} title="Add text at playhead (T)" onClick={() => addTextClip()} />
      <IconButton icon={<Bookmark size={16} />} title="Add marker (M)" onClick={addMarker} />
      <IconButton icon={<Magnet size={16} />} title={`Snapping ${snapping ? 'on' : 'off'} (N)`} active={snapping} onClick={() => set({ snapping: !snapping })} />
      <span className="sep" />
      <button type="button" className="btn small ghost" title="Set range start at playhead (I)" onClick={() => setRangePoint('in')}>
        In
      </button>
      <button type="button" className="btn small ghost" title="Set range end at playhead (O)" onClick={() => setRangePoint('out')}>
        Out
      </button>
      {range && (
        <>
          <span className="kbd" title="Selected range" style={{ marginLeft: 4 }}>
            {formatTime(range.start)} – {formatTime(range.end)}
          </span>
          <IconButton icon={<SquareSplitHorizontal size={16} />} title="Cut out the range and close the gap" onClick={deleteRange} />
          <IconButton icon={<Crop size={16} />} title="Keep only the range" onClick={keepOnlyRange} />
          <IconButton icon={<X size={15} />} title="Clear range (Alt+X)" onClick={clearRange} size="small" />
        </>
      )}
      <span className="spacer" />
      <div className="zoom">
        <IconButton icon={<Minus size={15} />} title="Zoom out (-)" size="small" onClick={() => zoomBy(1 / 1.5)} />
        <input
          className="range"
          type="range"
          min={0}
          max={1}
          step={0.001}
          value={toSlider(pps)}
          style={{ ['--pct' as string]: `${toSlider(pps) * 100}%` }}
          onChange={(e) => setPps(fromSlider(Number(e.target.value)))}
          aria-label="Timeline zoom"
        />
        <IconButton icon={<Plus size={15} />} title="Zoom in (+)" size="small" onClick={() => zoomBy(1.5)} />
      </div>
      <IconButton icon={<Expand size={15} />} title="Zoom to fit (Shift+Z)" onClick={zoomToFit} />
    </div>
  );
}
