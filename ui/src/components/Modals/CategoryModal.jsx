/* FluxDM — Modals/CategoryModal.jsx
 * Makes a category, or changes the one it is given: its name, the folder it offers and the extensions that put a file
 * in it. What is typed is checked the way the daemon checks it (model/categoryEdit.js), so that a mistake is shown
 * beside the field; what the daemon refuses for the other categories (a name or an extension that one of them has) is
 * shown as it says it. The dialog itself is Shared/Modal, which also keeps Escape and the close button from ending it
 * while a request is on its way. */
import React, { useState } from "react";
import { useDispatch } from "react-redux";
import { addCategory, changeCategory } from "../../store/categoryActions";
import FolderField from "../Shared/FolderField";
import Modal from "../Shared/Modal";
import { fieldEdge } from "../Shared/fieldEdge";
import { draftFromCategory, validateCategory } from "../../model/categoryEdit";

const EMPTY = { name: "", folder: "", extensions: "" };

const label = {fontSize:10,color:"var(--text-dim)",letterSpacing:1,display:"block",marginBottom:6};
const hint = {fontSize:9,color:"var(--text-dim)",margin:"6px 0 14px",lineHeight:1.5};
const field = (bad) => ({width:"100%",background:"var(--bg-base)",border:fieldEdge(bad),borderRadius:6,padding:"10px 12px",color:"var(--text-strong)",fontSize:12,fontFamily:"inherit",boxSizing:"border-box"});

/* category: the one to change, or null to make a new one. onClose: called when the dialog is done, after a save too. */
export default function CategoryModal({ category = null, onClose }) {
  const dispatch = useDispatch();
  const [form,setForm]       = useState(category ? draftFromCategory(category) : EMPTY);
  const [tried,setTried]     = useState(false);
  const [busy,setBusy]       = useState(false);
  const [refusal,setRefusal] = useState("");

  const set    = (name) => (value) => { setForm((now) => ({ ...now, [name]: value })); setRefusal(""); };
  const change = (name) => (e) => set(name)(e.target.value);

  const problem = validateCategory(form);
  const shown   = tried ? problem : null;
  const bad     = (name) => shown?.field === name;

  const submit = async (e) => {
    e.preventDefault();
    setTried(true);
    if (problem || busy) return;
    setBusy(true); setRefusal("");
    try {
      await dispatch(category ? changeCategory(category.id, form) : addCategory(form));
      onClose();
    } catch (err) {
      setRefusal((err && err.message) || "The category was not saved.");
      setBusy(false);
    }
  };

  return (
    <Modal labelledBy="category-title" onClose={onClose} busy={busy} width={520} radius={12} padding={28}>
      <form onSubmit={submit} noValidate>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:20}}>
          <span id="category-title" style={{color:"var(--text-strong)",fontSize:14,fontWeight:700,letterSpacing:1}}>{category ? "EDIT CATEGORY" : "NEW CATEGORY"}</span>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" style={{background:"none",border:"none",color:"var(--text-dim)",fontSize:18,cursor:busy?"default":"pointer"}}>×</button>
        </div>

        <label htmlFor="category-name" style={label}>NAME</label>
        <input id="category-name" value={form.name} onChange={change("name")} autoFocus spellCheck={false}
          aria-invalid={bad("name")} style={{...field(bad("name")),marginBottom:14}}/>

        <label htmlFor="category-folder" style={label}>DEFAULT FOLDER</label>
        <FolderField id="category-folder" value={form.folder} onChange={set("folder")} what="the default folder" busy={busy}
          placeholder="~/Videos" invalid={bad("folder")} describedBy="category-folder-hint"/>
        <div id="category-folder-hint" style={hint}>
          Optional. New downloads in this category are offered this folder; without one they are offered the default folder from Settings.
        </div>

        <label htmlFor="category-extensions" style={label}>FILE EXTENSIONS</label>
        <textarea id="category-extensions" value={form.extensions} onChange={change("extensions")} rows={3} spellCheck={false} placeholder=".mp4 .mkv .webm"
          aria-invalid={bad("extensions")} aria-describedby="category-extensions-hint" style={{...field(bad("extensions")),resize:"vertical"}}/>
        <div id="category-extensions-hint" style={hint}>
          Separated by spaces or commas. A file whose name ends in one of them is in this category, and the longest one that fits wins (.tar.gz, not .gz).
          Leave it empty for the category that takes every file that fits no other.
        </div>

        {(shown||refusal)&&(
          <div role="alert" style={{marginBottom:16,padding:"10px 12px",background:"var(--red-bg)",border:"1px solid var(--red)",borderRadius:6,color:"var(--red)",fontSize:11,wordBreak:"break-word"}}>
            {shown?shown.message:refusal}
          </div>
        )}

        <div style={{display:"flex",gap:10}}>
          <button type="button" onClick={onClose} disabled={busy} style={{flex:1,padding:11,background:"var(--bg-base)",border:"1px solid var(--border)",borderRadius:6,color:"var(--text-dim)",fontSize:12,cursor:"pointer",fontFamily:"inherit"}}>CANCEL</button>
          <button type="submit" disabled={busy} style={{flex:2,padding:11,background:"var(--green-bg)",border:"1px solid var(--green)",borderRadius:6,color:"var(--green)",fontSize:12,fontWeight:700,cursor:busy?"wait":"pointer",fontFamily:"inherit",letterSpacing:1}}>{busy?"SAVING…":category?"SAVE":"ADD CATEGORY"}</button>
        </div>
      </form>
    </Modal>
  );
}
