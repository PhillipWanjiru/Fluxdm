/* FluxDM — Downloads/DownloadList.jsx */
import React, { useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import DownloadItem from "./DownloadItem";
import StatCard from "../Shared/StatCard";
import SpeedGraph from "../Shared/SpeedGraph";
import { useSpeedHistory } from "../../hooks/useSpeedHistory";
import { formatSpeed } from "../../model/format";
import AddDownloadModal from "../Modals/AddDownloadModal";
import { categoryChosen, selectChosenCategory } from "../../store/categoriesSlice";
import { selectStale } from "../../store/connectionSlice";
import { selectCounts, selectTotalSpeed } from "../../store/downloadsSlice";
import { selectShownCounts, selectShownTab } from "../../store/selectors";

const TABS = ["active","queued","complete","failed"];

export default function DownloadList() {
  const [tab, setTab]         = useState("active");
  const [showAdd, setShowAdd] = useState(false);
  const dispatch              = useDispatch();
  const counts                = useSelector(selectCounts);          /* the cards: all downloads */
  const shown                 = useSelector(selectShownCounts);     /* the tabs: those of the chosen category */
  const chosen                = useSelector(selectChosenCategory);
  const filtered              = useSelector(s => selectShownTab(s, tab));
  const speed                 = useSelector(selectTotalSpeed);
  const stale                 = useSelector(selectStale);
  const speedHistory          = useSpeedHistory();

  return (
    <div style={{display:"flex",flexDirection:"column",height:"100%"}}>
      {showAdd&&<AddDownloadModal onClose={()=>setShowAdd(false)}/>}
      {chosen&&(
        <div style={{padding:"8px 20px",display:"flex",alignItems:"center",gap:10,borderBottom:"1px solid var(--border)",fontSize:11,color:"var(--text-dim)"}}>
          <span style={{minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
            Showing the downloads in <strong style={{color:"var(--text-strong)"}}>{chosen.name}</strong>
          </span>
          <button type="button" onClick={()=>dispatch(categoryChosen(null))} aria-label="Show all downloads" title="Show all downloads"
            style={{background:"none",border:"1px solid var(--border-control)",borderRadius:4,color:"var(--text-dim)",cursor:"pointer",fontFamily:"inherit",fontSize:11,lineHeight:1,padding:"3px 6px"}}>✕</button>
        </div>
      )}
      <div style={{padding:"0 20px",height:52,display:"flex",alignItems:"center",justifyContent:"space-between",borderBottom:"1px solid var(--border)"}}>
        <div role="group" aria-label="Show downloads that are" style={{display:"flex",gap:20}}>
          {TABS.map(t=>(
            <button key={t} type="button" onClick={()=>setTab(t)} aria-pressed={tab===t} style={{background:"none",border:"none",
              color:tab===t?"var(--text-strong)":"var(--text-dim)",fontSize:11,cursor:"pointer",fontFamily:"inherit",
              letterSpacing:1,padding:"0 0 14px",borderBottom:`2px solid ${tab===t?"var(--green)":"transparent"}`,textTransform:"uppercase"}}>
              {t}<span style={{marginLeft:6,color:t==="failed"&&shown.failed>0?"var(--red)":"var(--text-dim)"}}>{shown[t]}</span>
            </button>
          ))}
        </div>
        <button onClick={()=>setShowAdd(true)} style={{padding:"8px 16px",background:"var(--green)",border:"none",borderRadius:6,color:"var(--on-accent)",fontSize:11,fontWeight:700,cursor:"pointer",fontFamily:"inherit",letterSpacing:1}}>
          + ADD URL
        </button>
      </div>

      <div style={{margin:"16px 20px 0",background:"var(--bg-panel)",border:"1px solid var(--border)",borderRadius:8,padding:"12px 16px"}}>
        <div style={{display:"flex",justifyContent:"space-between",marginBottom:8}}>
          <span style={{fontSize:9,color:"var(--text-dim)",letterSpacing:1}}>LIVE SPEED</span>
          <span style={{fontSize:10,color:stale?"var(--text-dim)":"var(--green)"}}>↓ {stale?"—":formatSpeed(speed)}</span>
        </div>
        <SpeedGraph data={speedHistory}/>
      </div>

      <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:10,margin:"12px 20px 0"}}>
        <StatCard label="RUNNING"    value={counts.downloading} color="var(--green)"/>
        <StatCard label="QUEUED"     value={counts.queued}   color="var(--amber)"/>
        <StatCard label="COMPLETED"  value={counts.complete} color="var(--blue)"/>
        <StatCard label="TOTAL"      value={counts.total}    color="var(--purple)"/>
      </div>

      <div style={{flex:1,overflowY:"auto",padding:"12px 20px 20px"}}>
        {filtered.length===0&&<div style={{textAlign:"center",padding:40,color:"var(--text-dim)",fontSize:11}}>NO DOWNLOADS IN THIS VIEW</div>}
        {filtered.map(d=><DownloadItem key={d.id} dl={d} stale={stale}/>)}
      </div>
    </div>
  );
}
