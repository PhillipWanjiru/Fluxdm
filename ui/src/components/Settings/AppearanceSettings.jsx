/* FluxDM — Settings/AppearanceSettings.jsx
 * Dark, Light, or whichever the computer is set to. The choice is kept with the other settings, and
 * store/themeSync.js is what puts it on the page. */
import React from "react";
import { useSettings } from "../../hooks/useSettings";
import { THEME_CHOICES } from "../../model/theme";
import ToggleGroup from "../Shared/ToggleGroup";

export default function AppearanceSettings() {
  const { settings, update } = useSettings();
  return (
    <div style={{display:"flex",flexDirection:"column",gap:16,maxWidth:400}}>
      <div>
        <span style={{fontSize:10,color:"var(--text-dim)",letterSpacing:1,display:"block",marginBottom:6}}>THEME</span>
        <ToggleGroup label="Theme" choices={THEME_CHOICES} value={settings.theme} onChange={(theme)=>update({theme})}/>
        <div style={{fontSize:9,color:"var(--text-dim)",marginTop:6}}>
          Match system follows your computer's light or dark setting, and changes with it.
        </div>
      </div>
    </div>
  );
}
