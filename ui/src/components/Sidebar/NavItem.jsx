/* FluxDM — Sidebar/NavItem.jsx */
import React from "react";
export default function NavItem({ id, label, active, onClick }) {
  return (
    <button type="button" data-view={id} onClick={onClick} aria-current={active ? "page" : undefined} style={{
      width:"100%",display:"flex",alignItems:"center",padding:"9px 10px",
      background:active?"var(--green-bg)":"none",
      border:`1px solid ${active?"var(--green-line)":"transparent"}`,
      borderRadius:6,color:active?"var(--green)":"var(--text-dim)",
      fontSize:11,cursor:"pointer",fontFamily:"inherit",textAlign:"left",marginBottom:2
    }}>{label}</button>
  );
}
