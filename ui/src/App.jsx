/* FluxDM — src/App.jsx
 * The shell: the sidebar, the banner that says when the daemon is out of reach, and the view on show.
 *
 * The download list stays mounted while another view is on show (hidden, not removed), so it keeps its tab and the
 * speed graph its history. The scheduler and the settings read what they show from the daemon when they open, so they
 * are mounted only while on show.
 *
 * Each view is inside an error boundary: one that breaks is replaced by an alert, and the sidebar and the other views
 * stay usable. (A view that is left and come back to is drawn afresh; the list, which stays mounted, shows its alert
 * until Try again.) */
import React, { useState } from "react";
import Sidebar from "./components/Sidebar/Sidebar";
import DownloadList from "./components/Downloads/DownloadList";
import SchedulerView from "./components/Scheduler/SchedulerView";
import SettingsView from "./components/Settings/SettingsView";
import ConnectionBanner from "./components/Shared/ConnectionBanner";
import ErrorBoundary from "./components/Shared/ErrorBoundary";
import { useBandwidthSync } from "./hooks/useBandwidthSync";
import { useCategorySync } from "./hooks/useCategorySync";
import { useLiveSync } from "./hooks/useLiveSync";

const VIEWS = [
  { id: "downloads", label: "Downloads", Component: DownloadList, keepMounted: true },
  { id: "scheduler", label: "Scheduler", Component: SchedulerView },
  { id: "settings", label: "Settings", Component: SettingsView },
];

export default function App() {
  const [section, setSection] = useState("downloads");
  useLiveSync();
  useBandwidthSync();
  useCategorySync();
  return (
    <div style={{display:"flex",height:"100vh",background:"var(--bg-base)"}}>
      <Sidebar views={VIEWS} active={section} onNavigate={setSection} onChooseCategory={() => setSection("downloads")} />
      <main style={{flex:1,overflow:"hidden",display:"flex",flexDirection:"column"}}>
        <ConnectionBanner />
        {VIEWS.map(({ id, label, Component, keepMounted }) => {
          const shown = id === section;
          if (!shown && !keepMounted) return null;
          return (
            <div key={id} data-view={id} hidden={!shown} style={{flex:1,minHeight:0}}>
              <ErrorBoundary title={`${label} stopped working`}>
                <Component />
              </ErrorBoundary>
            </div>
          );
        })}
      </main>
    </div>
  );
}
