/* FluxDM — Downloads/SegmentBar.jsx
 * One small bar per segment, filled in proportion to the download's progress. The daemon reports the
 * aggregate only, so this is the overall progress drawn in segment-sized steps, not each segment's own. */
import React from "react";
import { State } from "../../model/downloads";
/* The bar is a graphic that has to be seen against its track (--border), so it needs 3:1 there. A paused or queued
 * download is drawn in the dimmed text colour (5:1); the #555 it had was 2.3:1. */
const BAR_COLOURS = { [State.COMPLETE]:"var(--blue)", [State.PAUSED]:"var(--text-dim)", [State.QUEUED]:"var(--text-dim)", [State.FAILED]:"var(--red)" };
/* muted: the progress is the last known, not current (see DownloadItem), so it is drawn like a paused one. */
export const barColour = (state=State.DOWNLOADING, muted=false) =>
  muted ? BAR_COLOURS[State.PAUSED] : BAR_COLOURS[state] || "var(--green)";

export default function SegmentBar({ pct=0, segments=8, state=State.DOWNLOADING, muted=false, label="Progress" }) {
  const count = Math.max(1, segments || 8);
  const filled = Math.round((pct/100)*count);
  const color = barColour(state, muted);
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}
      data-muted={muted ? "true" : undefined} style={{display:"flex",gap:2,margin:"6px 0 2px"}}>
      {Array.from({length:count}).map((_,i)=>(
        <div key={i} data-testid="segment" style={{height:4,flex:1,borderRadius:2,
          background:i<filled?color:"var(--border)",transition:"background 0.3s"}}/>
      ))}
    </div>
  );
}
