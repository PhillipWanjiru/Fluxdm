/* FluxDM — Modals/ConfirmModal.jsx
 * Asks before something that cannot be undone. Cancel has the focus when it opens, so Enter or a stray space bar
 * does not destroy anything, and Escape cancels. The dialog itself is Shared/Modal. */
import React from "react";
import Modal from "../Shared/Modal";

export default function ConfirmModal({ title = "Are you sure?", message, confirmLabel = "Confirm", onConfirm, onCancel }) {
  return (
    <Modal role="alertdialog" labelledBy="confirm-title" describedBy="confirm-message" onClose={onCancel} width={380} radius={10} padding={24}>
      <div id="confirm-title" style={{color:"var(--text-strong)",fontSize:13,fontWeight:700,letterSpacing:1,marginBottom:10}}>{title}</div>
      <div id="confirm-message" style={{color:"var(--text-main)",marginBottom:20,fontSize:12,lineHeight:1.5,wordBreak:"break-word"}}>{message}</div>
      <div style={{display:"flex",gap:10}}>
        <button type="button" autoFocus onClick={onCancel} style={{flex:1,padding:10,background:"var(--bg-base)",border:"1px solid var(--border)",borderRadius:6,color:"var(--text-dim)",cursor:"pointer",fontFamily:"inherit"}}>Cancel</button>
        <button type="button" onClick={onConfirm} style={{flex:1,padding:10,background:"var(--red-bg)",border:"1px solid var(--red)",borderRadius:6,color:"var(--red)",cursor:"pointer",fontFamily:"inherit"}}>{confirmLabel}</button>
      </div>
    </Modal>
  );
}
