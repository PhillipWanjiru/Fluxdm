/* FluxDM — Settings/NetworkSettings.jsx
 * The limit on all downloads together (the daemon's, GlobalLimit.jsx) and how many segments a new download gets. */
import React from "react";
import { useSettings } from "../../hooks/useSettings";
import { SEGMENT_CHOICES } from "../../model/destination";
import ToggleGroup from "../Shared/ToggleGroup";
import GlobalLimit from "./GlobalLimit";
export default function NetworkSettings() {
  const { settings, update } = useSettings();
  return (
    <div style={{display:"flex",flexDirection:"column",gap:16,maxWidth:400}}>
      <GlobalLimit />
      <div>
        <span style={{fontSize:10,color:"var(--text-dim)",letterSpacing:1,display:"block",marginBottom:6}}>DEFAULT SEGMENTS</span>
        <ToggleGroup label="Default segments" choices={SEGMENT_CHOICES} format={(n)=>`${n}×`} value={settings.defaultSegments} onChange={(defaultSegments)=>update({defaultSegments})}/>
      </div>
    </div>
  );
}
