/* FluxDM — Downloads/StatusBadge.jsx */
import React from "react";
import { State } from "../../model/downloads";
const BADGES = {
  [State.DOWNLOADING]: {label:"RUNNING",color:"#4af48a",bg:"#0a1f12"},
  [State.COMPLETE]:    {label:"DONE",  color:"#4ab3f4",bg:"#0a1220"},
  [State.QUEUED]:      {label:"QUEUE", color:"#f4c44a",bg:"#1f1a0a"},
  [State.PAUSED]:      {label:"PAUSED",color:"#888",   bg:"#1a1a1a"},
  [State.FAILED]:      {label:"FAILED",color:"#f44a4a",bg:"#1f0a0a"},
};
/* muted: what the badge says may be out of date (see DownloadItem), so it is drawn in the grey of a paused one. */
const MUTED = { color:"#888", bg:"#1a1a1a" };
/* The label and the two colours of a badge. Its text is read, so it needs 4.5:1 on the badge's own background. */
export const badgeOf = (state=State.QUEUED, muted=false) => {
  const badge = BADGES[state] || BADGES[State.QUEUED];
  return muted ? { ...badge, ...MUTED } : badge;
};

export default function StatusBadge({ state=State.QUEUED, muted=false }) {
  const s = badgeOf(state, muted);
  return (
    <span style={{fontSize:9,fontWeight:700,color:s.color,background:s.bg,
      padding:"3px 7px",borderRadius:4,letterSpacing:1,
      border:`1px solid ${s.color}33`,fontFamily:"monospace"}}>
      {s.label}
    </span>
  );
}
