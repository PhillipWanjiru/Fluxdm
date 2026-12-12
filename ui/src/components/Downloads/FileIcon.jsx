/* FluxDM — Downloads/FileIcon.jsx */
import React from "react";
import { TONES } from "../Shared/tones";
/* The label of an icon is read, so it needs 4.5:1 on the icon's own tint. A file of no known kind is grey. */
export const FILE_TYPES = {
  iso:     {label:"ISO", ...TONES.blue},
  archive: {label:"ZIP", ...TONES.amber},
  video:   {label:"VID", ...TONES.green},
  audio:   {label:"AUD", ...TONES.purple},
  pdf:     {label:"PDF", ...TONES.red},
  default: {label:"FILE",...TONES.grey},
};
export default function FileIcon({ type="default" }) {
  const t = Object.hasOwn(FILE_TYPES, type) ? FILE_TYPES[type] : FILE_TYPES.default; /* not "constructor", not "__proto__" */
  return (
    <div style={{width:36,height:36,borderRadius:6,background:t.bg,
      display:"flex",alignItems:"center",justifyContent:"center",
      fontFamily:"monospace",fontSize:9,fontWeight:700,color:t.color,
      letterSpacing:0.5,flexShrink:0,border:`1px solid ${t.line}`}}>
      {t.label}
    </div>
  );
}
