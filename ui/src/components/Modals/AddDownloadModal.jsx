/* FluxDM — Modals/AddDownloadModal.jsx
 * Asks for an address and where to save it. The daemon needs both (POST /api/downloads: url and filePath), and
 * refuses a path that another open download already uses, so what it answers is shown here, not swallowed. The dialog
 * itself is Shared/Modal, which is also what keeps Escape and the close button from ending it while a request is on
 * its way.
 *
 * The folder is offered, not fixed. Until the user types in that field it is the folder of the category the file name
 * puts the download in (model/categories.folderFor), or the default folder from the settings when there is none, so it
 * changes as the name does and says whose it is. What the user types, or chooses with the Browse button
 * (Shared/FolderField, in the desktop app), is theirs from then on, even if it is nothing. */
import React, { useMemo, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { start } from "../../api/downloads";
import { useSettings } from "../../hooks/useSettings";
import { selectCategories } from "../../store/categoriesSlice";
import { upserted } from "../../store/downloadsSlice";
import FolderField from "../Shared/FolderField";
import Modal from "../Shared/Modal";
import ToggleGroup from "../Shared/ToggleGroup";
import { fieldEdge } from "../Shared/fieldEdge";
import { categoryFinder, folderFor } from "../../model/categories";
import { SEGMENT_CHOICES, fileNameFromUrl, joinPath, validateDownload } from "../../model/destination";

const label = {fontSize:10,color:"var(--text-dim)",letterSpacing:1,display:"block",marginBottom:6};
const field = (bad) => ({width:"100%",background:"var(--bg-base)",border:fieldEdge(bad),borderRadius:6,padding:"10px 12px",color:"var(--text-strong)",fontSize:12,fontFamily:"inherit",boxSizing:"border-box"});
const noteStyle = {fontSize:9,color:"var(--text-dim)",marginBottom:6,minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"};

export default function AddDownloadModal({ onClose }) {
  const dispatch = useDispatch();
  const { settings } = useSettings();
  const categories = useSelector(selectCategories);   /* null until the daemon has been asked: then nothing is offered */
  const [url,setUrl]             = useState("");
  const [fileName,setFileName]   = useState("");
  const [nameEdited,setEdited]   = useState(false);
  const [typedFolder,setTyped]   = useState(null);    /* null until the user types in the folder field */
  const [segs,setSegs]           = useState(settings.defaultSegments);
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

  const problem = validateDownload({ url, directory, fileName });
  const shown   = tried ? problem : null;
  const target  = joinPath(directory, fileName.trim());

  const submit = async (e) => {
    e.preventDefault();
    setTried(true);
    if (problem || busy) return;
    setBusy(true); setRefusal("");
    try {
      dispatch(upserted(await start({ url: url.trim(), filePath: target, segments: segs })));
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
        <input id="add-url" value={url} onChange={e=>changeUrl(e.target.value)} placeholder="https://" autoFocus spellCheck={false}
          aria-invalid={shown?.field==="url"} style={{...field(shown?.field==="url"),marginBottom:14}}/>

        <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",gap:12}}>
          <label htmlFor="add-dir" style={{...label,flex:"none"}}>SAVE TO FOLDER</label>
          {whose&&<span id="add-dir-note" title={whose} style={noteStyle}>{whose}</span>}
        </div>
        <FolderField id="add-dir" value={directory} onChange={setTyped} what="the folder to save to" busy={busy}
          describedBy={whose?"add-dir-note":undefined} invalid={shown?.field==="directory"} style={{marginBottom:14}}/>

        <label htmlFor="add-name" style={label}>FILE NAME</label>
        <input id="add-name" value={fileName} onChange={e=>{setFileName(e.target.value);setEdited(true);}} spellCheck={false}
          aria-invalid={shown?.field==="fileName"} style={field(shown?.field==="fileName")}/>
        <div style={{fontSize:9,color:"var(--text-dim)",margin:"6px 0 14px",wordBreak:"break-all",minHeight:11}}>{target&&fileName.trim()?`→ ${target}`:""}</div>

        <span style={label}>SEGMENTS</span>
        <ToggleGroup label="Segments" choices={SEGMENT_CHOICES} format={(n)=>`${n}×`} value={segs} onChange={setSegs} style={{marginBottom:20}}/>

        {(shown||refusal)&&(
          <div role="alert" style={{marginBottom:16,padding:"10px 12px",background:"var(--red-bg)",border:"1px solid var(--red)",borderRadius:6,color:"var(--red)",fontSize:11}}>
            {shown?shown.message:refusal}
          </div>
        )}

        <div style={{display:"flex",gap:10}}>
          <button type="button" onClick={onClose} disabled={busy} style={{flex:1,padding:11,background:"var(--bg-base)",border:"1px solid var(--border)",borderRadius:6,color:"var(--text-dim)",fontSize:12,cursor:"pointer",fontFamily:"inherit"}}>CANCEL</button>
          <button type="submit" disabled={busy} style={{flex:2,padding:11,background:"var(--green-bg)",border:"1px solid var(--green)",borderRadius:6,color:"var(--green)",fontSize:12,fontWeight:700,cursor:busy?"wait":"pointer",fontFamily:"inherit",letterSpacing:1}}>{busy?"STARTING…":"START DOWNLOAD"}</button>
        </div>
      </form>
    </Modal>
  );
}
