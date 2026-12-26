/* FluxDM — Shared/Modal.jsx
 * The one dialog that every dialog is built on (ConfirmModal, AddDownloadModal, and the ones to come).
 *
 * - It is drawn in a node of its own at the end of <body>, and everything else in <body> is made inert and hidden
 *   from screen readers while it is open: nothing behind it can be clicked, tabbed to or read out.
 * - The focus goes in, to what asked for autoFocus, else to the first control, else to the dialog's own box. Tab and
 *   Shift+Tab wrap round inside it, and the focus is pulled back if something puts it outside anyway. When the dialog
 *   closes, the focus returns to what had it when it opened.
 * - Escape closes the top dialog and only that one, and not while it is busy: a request is on its way, and its answer
 *   is to be seen before the dialog goes. One listener on the document answers Escape and Tab for all of them.
 * - A click outside the box does nothing. What a dialog asks is not given up by a stray click.
 * - A box that is taller than the window is not cut off: the overlay scrolls to the rest of it. The overlay does not
 *   centre the box, the box does, with auto margins, which give way when there is no room (centring it from the overlay
 *   cuts the top and the bottom off equally, and the top cannot be scrolled to). A box wider than the window shrinks.
 *
 * `role` is "dialog", or "alertdialog" for a question that must be answered. `labelledBy` and `describedBy` are the ids
 * of the elements inside that name and describe it. The box is sized by `width`, `radius` and `padding`. */
import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const FOCUSABLE = "a[href], button, input, select, textarea, [tabindex]";
const NOT_DRAWN = new Set(["SCRIPT", "STYLE", "LINK", "META", "TEMPLATE", "NOSCRIPT"]);

/* A control in a disabled fieldset is disabled, though its own `disabled` says no, and it cannot take the focus. The
 * fieldset's first legend is the exception, as in the HTML standard. */
function lockedByFieldset(el) {
  for (let fieldset = el.closest("fieldset[disabled]"); fieldset; fieldset = fieldset.parentElement?.closest("fieldset[disabled]")) {
    const legend = Array.from(fieldset.children).find((child) => child.tagName === "LEGEND");
    if (!legend?.contains(el)) return true;
  }
  return false;
}

/* What a person can reach with Tab inside `root`, in order. (Hidden by layout is not looked at: that needs a real
 * browser, and the dialogs do not hide things that way.) */
function focusables(root) {
  return Array.from(root.querySelectorAll(FOCUSABLE)).filter(
    (el) => !el.disabled && !lockedByFieldset(el) && el.tabIndex >= 0 && el.type !== "hidden" && !el.closest("[hidden], [inert]")
  );
}

/* Where the focus goes when Tab is pressed in `box`: the other end if it would leave, the near end if it is not
 * on a control at all (on the box, say, or on a button that has just been disabled); null to let the browser move it. */
function tabTarget(box, backwards) {
  const items = focusables(box);
  if (items.length === 0) return box;
  const at = items.indexOf(document.activeElement);
  if (at === -1) return backwards ? items[items.length - 1] : items[0];
  if (backwards && at === 0) return items[items.length - 1];
  if (!backwards && at === items.length - 1) return items[0];
  return null;
}

/* The dialogs that are open, the top one last. */
const open = [];

function onKeyDown(event) {
  const top = open[open.length - 1];
  if (!top || event.defaultPrevented || event.isComposing) return;
  if (event.key === "Escape" && !top.busy()) {
    event.preventDefault();
    top.close();
  } else if (event.key === "Tab" && top.box()) {
    const target = tabTarget(top.box(), event.shiftKey);
    if (target) {
      event.preventDefault();
      target.focus();
    }
  }
}

function register(dialog) {
  if (open.length === 0) document.addEventListener("keydown", onKeyDown);
  open.push(dialog);
}

function unregister(dialog) {
  const at = open.indexOf(dialog);
  if (at !== -1) open.splice(at, 1);
  if (open.length === 0) document.removeEventListener("keydown", onKeyDown);
}

/* Making the rest of the page inert is counted, because a dialog can open over a dialog: the first one is held by
 * the second, and the page behind both by each, and it is free again only when the last of them lets go. What an
 * element said about aria-hidden before is put back. */
const held = new Map();

function hold(el) {
  const entry = held.get(el);
  if (entry) {
    entry.count += 1;
    return;
  }
  held.set(el, { count: 1, ariaHidden: el.getAttribute("aria-hidden") });
  el.setAttribute("inert", "");
  el.setAttribute("aria-hidden", "true");
}

function release(el) {
  const entry = held.get(el);
  if (!entry) return;
  entry.count -= 1;
  if (entry.count > 0) return;
  held.delete(el);
  el.removeAttribute("inert");
  if (entry.ariaHidden === null) el.removeAttribute("aria-hidden");
  else el.setAttribute("aria-hidden", entry.ariaHidden);
}

export default function Modal({ role = "dialog", labelledBy, describedBy, onClose, busy = false, width = 480, radius = 12, padding = 24, children }) {
  const [host, setHost] = useState(null);
  const box = useRef(null);
  const latest = useRef({});
  latest.current = { onClose, busy };

  /* What the dialog does with the focus while it is open, once there is a node to draw it in. This comes before the
   * next effect on purpose: when the dialog closes, effects are undone in the order they are written, and the pull
   * back must be gone before the focus returns to what opened it, or it would pull it straight back in. */
  useLayoutEffect(() => {
    if (!host) return undefined;
    const here = box.current;
    /* React's autoFocus has already been at work: the focus stays where it put it. */
    if (!here.contains(document.activeElement)) (focusables(here)[0] || here).focus();

    let last = document.activeElement; /* the control inside that had the focus last, where it is put back */
    const onFocusIn = (event) => {
      if (here.contains(event.target)) {
        last = event.target;
      } else if (open[open.length - 1]?.box() === here) {
        const items = focusables(here);
        (items.includes(last) ? last : items[0] || here).focus();
      }
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, [host]);

  /* What it takes to be open: a place on the stack of dialogs, the node it is drawn in, the page it makes inert, and
   * what had the focus before. All of it is done before anything of the dialog is drawn: autoFocus inside would
   * move the focus first, and a dialog opened over another is to be the top one when it does. */
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const dialog = { box: () => box.current, close: () => latest.current.onClose?.(), busy: () => latest.current.busy };
    register(dialog);
    const node = document.createElement("div");
    document.body.appendChild(node);
    const behind = Array.from(document.body.children).filter((el) => el !== node && !NOT_DRAWN.has(el.tagName));
    behind.forEach(hold);
    setHost(node);
    return () => {
      unregister(dialog);
      behind.forEach(release);
      node.remove();
      opener?.focus(); /* does nothing for what is gone, and for <body> */
    };
  }, []);

  if (!host) return null;
  return createPortal(
    <div style={{ position: "fixed", inset: 0, background: "var(--scrim)", display: "flex", overflowY: "auto", padding: 16, boxSizing: "border-box", zIndex: 100 }}>
      <div
        ref={box}
        role={role}
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        tabIndex={-1}
        style={{
          background: "var(--bg-dialog)", border: "1px solid var(--border)", borderRadius: radius, padding, width,
          maxWidth: `calc(100% - ${padding * 2 + 2}px)`, margin: "auto", fontFamily: "monospace", outline: "none",
        }}
      >
        {children}
      </div>
    </div>,
    host
  );
}
