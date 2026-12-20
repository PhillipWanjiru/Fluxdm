/* FluxDM — Modals/AddDownloadModal.jsx
 * Asks for an address and where to save it, and when to start it. The daemon needs the first two (POST /api/downloads:
 * url and filePath), and refuses a path that another open download already uses, so what it answers is shown here, not
 * swallowed. The dialog itself is Shared/Modal, which is also what keeps Escape and the close button from ending it while
 * a request is on its way.
 *
 * The folder is offered, not fixed. Until the user types in that field it is the folder of the category the file name
 * puts the download in (model/categories.folderFor), or the default folder from the settings when there is none, so it
 * changes as the name does and says whose it is. What the user types, or chooses with the Browse button
 * (Shared/FolderField, in the desktop app), is theirs from then on, even if it is nothing.
 *
 * It starts now, which is the default, or it is added paused and waits in the list for the user, or it starts at a set
 * time. For the last the download is added paused (POST /api/downloads?paused=true) and then given a task in the
 * schedule (POST /api/scheduler), the same task the Scheduler makes and asked for with the same fields. If the daemon
 * refuses the task, the download is in the list already: the dialog says so, holds the download's own fields still, and
 * offers the schedule again, so that nothing is added twice. Closing it then leaves the download paused. */
import React, { useMemo, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { start } from "../../api/downloads";
import { createTask } from "../../api/scheduler";
import { useSettings } from "../../hooks/useSettings";
import { selectCategories } from "../../store/categoriesSlice";
import { upserted } from "../../store/downloadsSlice";
import { scheduleChanged } from "../../store/scheduleSlice";
import ScheduleFields from "../Scheduler/ScheduleFields";
import FolderField from "../Shared/FolderField";
import Modal from "../Shared/Modal";
import ToggleGroup from "../Shared/ToggleGroup";
import { fieldEdge } from "../Shared/fieldEdge";
import { categoryFinder, folderFor } from "../../model/categories";
import { SEGMENT_CHOICES, fileNameFromUrl, joinPath, validateDownload } from "../../model/destination";
import { validateWhen } from "../../model/tasks";
import { browserZone, resolveLocal } from "../../model/zones";

const label = {fontSize:10,color:"var(--text-dim)",letterSpacing:1,display:"block",marginBottom:6};
const field = (bad) => ({width:"100%",background:"var(--bg-base)",border:fieldEdge(bad),borderRadius:6,padding:"10px 12px",color:"var(--text-strong)",fontSize:12,fontFamily:"inherit",boxSizing:"border-box"});
const noteStyle = {fontSize:9,color:"var(--text-dim)",marginBottom:6,minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"};

/* When it starts: what the choice says, what the button says, what the button says while the daemon is answering, and a
 * line that says what the choice means. */
const STARTS = {
  now:    {label:"Now",           send:"START DOWNLOAD",   sending:"STARTING…",   help:""},
  paused: {label:"Paused",        send:"ADD PAUSED",       sending:"ADDING…",     help:"It is added to the list and waits there until you resume it."},
  later:  {label:"At a set time", send:"ADD AND SCHEDULE", sending:"SCHEDULING…", help:"It is added paused, and a schedule starts it at the time below."},
};
const START_CHOICES = Object.entries(STARTS).map(([value,{label}]) => ({value,label}));
/* What the button says once the download is in the list and only its schedule is left to make. */
const SCHEDULE_ONLY = {send:"SCHEDULE", sending:"SCHEDULING…"};

export default function AddDownloadModal({ onClose }) {
  const dispatch = useDispatch();
  const { settings } = useSettings();
  const categories = useSelector(selectCategories);   /* null until the daemon has been asked: then nothing is offered */
  const [url,setUrl]             = useState("");
  const [fileName,setFileName]   = useState("");
  const [nameEdited,setEdited]   = useState(false);
  const [typedFolder,setTyped]   = useState(null);    /* null until the user types in the folder field */
  const [segs,setSegs]           = useState(settings.defaultSegments);
  const [mode,setMode]         = useState("now");    /* when it starts: a key of STARTS */
  const [when,setWhen]           = useState("");
  const [zone,setZone]           = useState(browserZone);
  const [repeat,setRepeat]       = useState("0");
  const [added,setAdded]         = useState(null);     /* the download that is in the list with no schedule yet, once the daemon has refused it one */
  const [tried,setTried]         = useState(false);
  const [busy,setBusy]           = useState(false);
  const [refusal,setRefusal]     = useState("");

  const find      = useMemo(() => categoryFinder(categories || []), [categories]);
  const offered   = folderFor(find, fileName.trim(), settings.downloadDir);
  const directory = typedFolder ?? offered.folder;
  const whose     = typedFolder === null && offered.category ? `Folder of the category “${offered.category.name}”` : "";

  const changeUrl = (value) => {
    setUrl(value); setRefusal("");
    if (!nameEdited) setFileName(fileNameFromUrl(value));   /* until the user names the file themselves */
  };

  /* What is wrong with what was asked for, the download first and then the time. Checked again as the form is sent, since
   * a time that was ahead when it was typed may not be any more. A download that is in the list is not checked again. */
  const locked  = added !== null;
  const check   = () => {
    const wrong = locked ? null : validateDownload({ url, directory, fileName });
    return wrong || (mode === "later" ? validateWhen({ when, zone, nowMs: Date.now() }) : null);
  };
  const shown   = tried ? check() : null;
  const inTime  = shown && (shown.field === "when" || shown.field === "zone") ? shown : null;   /* said beside the fields too */
  const target  = joinPath(directory, fileName.trim());
  const words   = locked ? SCHEDULE_ONLY : STARTS[mode];

  const changeMode = (value) => {
    setMode(value); setRefusal("");
  };
  const changeSchedule = (patch) => {
    if ("when" in patch) setWhen(patch.when);
    if ("zone" in patch) setZone(patch.zone);
    if ("repeat" in patch) setRepeat(patch.repeat);
    setRefusal("");
  };

  const submit = async (e) => {
    e.preventDefault();
    setTried(true);
    if (busy || check()) return;
    setBusy(true); setRefusal("");
    try {
      let download = added;
      if (!download) {
        const request = { url: url.trim(), filePath: target, segments: segs };
        download = mode === "now" ? await start(request) : await start(request, { paused: true });
        dispatch(upserted(download));
      }
      if (mode === "later") {
        setAdded(download);   /* from here the download is in the list, whatever becomes of its schedule */
        await createTask({ downloadId: download.id, triggerAt: resolveLocal(when, zone).secs, repeatSecs: Number(repeat), zone });
        dispatch(scheduleChanged());
      }
      onClose();
    } catch (err) {
      setRefusal(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal labelledBy="add-title" onClose={onClose} busy={busy} width={520} radius={12} padding={28}>
      <form onSubmit={submit} noValidate>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:20}}>
          <span id="add-title" style={{color:"var(--text-strong)",fontSize:14,fontWeight:700,letterSpacing:1}}>NEW DOWNLOAD</span>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" style={{background:"none",border:"none",color:"var(--text-dim)",fontSize:18,cursor:busy?"default":"pointer"}}>×</button>
        </div>

        <label htmlFor="add-url" style={label}>URL</label>
        <input id="add-url" value={url} onChange={e=>changeUrl(e.target.value)} placeholder="https://" autoFocus spellCheck={false} readOnly={locked}
          aria-invalid={shown?.field==="url"} style={{...field(shown?.field==="url"),marginBottom:14}}/>

        <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",gap:12}}>
          <label htmlFor="add-dir" style={{...label,flex:"none"}}>SAVE TO FOLDER</label>
          {whose&&<span id="add-dir-note" title={whose} style={noteStyle}>{whose}</span>}
        </div>
        <FolderField id="add-dir" value={directory} onChange={setTyped} what="the folder to save to" busy={busy} readOnly={locked}
          describedBy={whose?"add-dir-note":undefined} invalid={shown?.field==="directory"} style={{marginBottom:14}}/>

        <label htmlFor="add-name" style={label}>FILE NAME</label>
        <input id="add-name" value={fileName} onChange={e=>{setFileName(e.target.value);setEdited(true);}} spellCheck={false} readOnly={locked}
          aria-invalid={shown?.field==="fileName"} style={field(shown?.field==="fileName")}/>
        <div style={{fontSize:9,color:"var(--text-dim)",margin:"6px 0 14px",wordBreak:"break-all",minHeight:11}}>{target&&fileName.trim()?`→ ${target}`:""}</div>

        <span style={label}>SEGMENTS</span>
        <ToggleGroup label="Segments" choices={SEGMENT_CHOICES} format={(n)=>`${n}×`} value={segs} onChange={setSegs} disabled={locked} style={{marginBottom:14}}/>

        <span style={label}>START</span>
        <ToggleGroup label="When to start" choices={START_CHOICES} value={mode} onChange={changeMode} disabled={locked} describedBy="add-start-help" style={{marginBottom:6}}/>
        <div id="add-start-help" style={{fontSize:9,color:"var(--text-dim)",marginBottom:14,minHeight:11}}>{locked?"":STARTS[mode].help}</div>

        {mode==="later"&&(
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"4px 12px",alignItems:"start",marginBottom:6}}>
            <ScheduleFields idPrefix="add-schedule" when={when} zone={zone} repeat={repeat} onChange={changeSchedule} problem={inTime} busy={busy}/>
          </div>
        )}

        {locked&&!busy&&(
          <div role="status" style={{marginBottom:16,padding:"10px 12px",background:"var(--bg-base)",border:"1px solid var(--border)",borderRadius:6,color:"var(--text-main)",fontSize:11}}>
            The download is in the list, paused, and has no schedule yet. Try the schedule again, or leave it paused.
          </div>
        )}

        {(shown||refusal)&&(
          <div role="alert" style={{marginBottom:16,padding:"10px 12px",background:"var(--red-bg)",border:"1px solid var(--red)",borderRadius:6,color:"var(--red)",fontSize:11}}>
            {shown?shown.message:refusal}
          </div>
        )}

        <div style={{display:"flex",gap:10}}>
          <button type="button" onClick={onClose} disabled={busy} style={{flex:1,padding:11,background:"var(--bg-base)",border:"1px solid var(--border)",borderRadius:6,color:"var(--text-dim)",fontSize:12,cursor:"pointer",fontFamily:"inherit"}}>{locked?"LEAVE PAUSED":"CANCEL"}</button>
          <button type="submit" disabled={busy} style={{flex:2,padding:11,background:"var(--green-bg)",border:"1px solid var(--green)",borderRadius:6,color:"var(--green)",fontSize:12,fontWeight:700,cursor:busy?"wait":"pointer",fontFamily:"inherit",letterSpacing:1}}>{busy?words.sending:words.send}</button>
        </div>
      </form>
    </Modal>
  );
}
