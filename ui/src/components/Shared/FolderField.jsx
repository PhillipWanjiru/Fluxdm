/* FluxDM — Shared/FolderField.jsx
 * A field for a folder, with a Browse button beside it that opens the system's folder dialog when the desktop shell
 * has one (api/shell.js). In a plain browser there is no button and the folder is typed. What the dialog answers goes
 * into the field as if the user had typed it, through the same onChange(text), so each form treats it as it treats
 * typing; a dialog that was given up leaves the field as it was.
 *
 * what: what the folder is for, which names the button for a screen reader ("Browse for the folder to save to").
 * busy: the form is sending, so Browse is not offered a second job.
 * readOnly: the folder can be read and not changed (a download that is in the list has its folder), so there is no
 * Browse either. */
import React, { useEffect, useRef, useState } from "react";
import { canPickFolder, pickFolder } from "../../api/shell";
import { fieldEdge } from "./fieldEdge";

export default function FolderField({
  id, value, onChange, what = "the folder", invalid = false, describedBy, placeholder,
  busy = false, readOnly = false, inputStyle, style,
}) {
  const [asking, setAsking] = useState(false);
  const open = useRef(false); /* a dialog is open: a click that comes while it is cannot open a second */
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const browse = async () => {
    if (open.current) return;
    open.current = true;
    setAsking(true);
    const chosen = await pickFolder(value); /* never rejects */
    open.current = false;
    if (!alive.current) return; /* the form was closed while the dialog was open */
    setAsking(false);
    if (chosen) onChange(chosen);
  };

  return (
    <div style={{ display: "flex", alignItems: "stretch", gap: 8, ...style }}>
      <input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        readOnly={readOnly}
        spellCheck={false}
        placeholder={placeholder}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        style={{
          flex: 1, minWidth: 0, background: "var(--bg-base)", border: fieldEdge(invalid), borderRadius: 6, padding: "10px 12px",
          color: "var(--text-strong)", fontSize: 12, fontFamily: "inherit", boxSizing: "border-box", ...inputStyle,
        }}
      />
      {canPickFolder() && !readOnly && (
        <button
          type="button"
          onClick={browse}
          disabled={busy}
          aria-label={`Browse for ${what}`}
          aria-busy={asking || undefined}
          style={{
            flex: "none", padding: "0 14px", background: "var(--bg-panel)", border: fieldEdge(false), borderRadius: 6,
            color: "var(--text-main)", fontSize: 10, fontWeight: 700, letterSpacing: 1, fontFamily: "inherit",
            cursor: busy ? "default" : asking ? "wait" : "pointer", opacity: busy ? 0.5 : 1,
          }}
        >
          BROWSE
        </button>
      )}
    </div>
  );
}
