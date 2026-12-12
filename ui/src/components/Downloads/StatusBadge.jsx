/* FluxDM — Downloads/StatusBadge.jsx */
import React from "react";
import { State } from "../../model/downloads";
import { TONES } from "../Shared/tones";
const BADGES = {
  [State.DOWNLOADING]: {label:"RUNNING",...TONES.green},
  [State.COMPLETE]:    {label:"DONE",   ...TONES.blue},
  [State.QUEUED]:      {label:"QUEUE",  ...TONES.amber},
  [State.PAUSED]:      {label:"PAUSED", ...TONES.grey},
  [State.FAILED]:      {label:"FAILED", ...TONES.red},
};
/* muted: what the badge says may be out of date (see DownloadItem), so it is drawn in the grey of a paused one. */
const MUTED = TONES.grey;
/* The label and the colours of a badge. Its text is read, so it needs 4.5:1 on the badge's own tint. */
export const badgeOf = (state=State.QUEUED, muted=false) => {
  const badge = BADGES[state] || BADGES[State.QUEUED];
  return muted ? { ...badge, ...MUTED } : badge;
};

export default function StatusBadge({ state=State.QUEUED, muted=false }) {
  const s = badgeOf(state, muted);
  return (
    <span data-muted={muted ? "true" : undefined} style={{fontSize:9,fontWeight:700,color:s.color,background:s.bg,
      padding:"3px 7px",borderRadius:4,letterSpacing:1,
      border:`1px solid ${s.line}`,fontFamily:"monospace"}}>
      {s.label}
    </span>
  );
}
