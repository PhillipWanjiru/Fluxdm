/* FluxDM — Settings/CategorySettings.jsx
 * The categories: what each is called, the folder it offers, and the extensions that put a file in it. Make one, change
 * one, delete one (after asking). The list is the one the sidebar shows (store/categoriesSlice.js), read again each
 * time this is opened, so that what is changed here is what the daemon has. */
import React, { useEffect, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { selectCategories, selectCategoriesError } from "../../store/categoriesSlice";
import { loadCategories, removeCategory } from "../../store/categoryActions";
import { MAX_CATEGORIES, takesOver } from "../../model/categoryEdit";
import CategoryModal from "../Modals/CategoryModal";
import ConfirmModal from "../Modals/ConfirmModal";

const note = {fontSize:10,color:"var(--text-dim)",lineHeight:1.5};
const alertBox = {marginBottom:12,padding:"8px 10px",background:"var(--red-bg)",border:"1px solid var(--red)",borderRadius:6,color:"var(--red)",fontSize:11,wordBreak:"break-word"};
const button = (colour, off) => ({background:"none",border:`1px solid ${colour}`,borderRadius:4,color:colour==="var(--border-control)"?"var(--text-main)":colour,padding:"5px 10px",cursor:off?"default":"pointer",opacity:off?0.5:1,fontFamily:"monospace",fontSize:10,flexShrink:0});

/* What happens to the downloads of a category that is deleted. */
function afterDeleting(categories, category) {
  const heir = takesOver(categories, category.id);
  return heir
    ? `The downloads that are in it are listed under “${heir.name}” from then on.`
    : "The downloads that are in it are then in no category; All downloads still lists them.";
}

function Row({ category, canDelete, onEdit, onDelete }) {
  return (
    <li data-testid={`category-${category.id}`} style={{listStyle:"none",background:"var(--bg-panel)",border:"1px solid var(--border)",borderRadius:8,padding:"12px 16px",marginBottom:8,display:"flex",justifyContent:"space-between",alignItems:"center",gap:16}}>
      <div style={{minWidth:0,flex:1}}>
        <div title={category.name} style={{fontSize:12,fontWeight:700,color:"var(--text-strong)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",marginBottom:4}}>{category.name}</div>
        <div style={{...note,wordBreak:"break-all"}}>{category.folder === null ? "Folder: the default folder (see Storage)" : `Folder: ${category.folder}`}</div>
        <div style={{fontSize:10,color:"var(--text-main)",marginTop:4,lineHeight:1.5,wordBreak:"break-word"}}>
          {category.extensions.length === 0 ? "Takes the files that fit no other category." : category.extensions.join(" ")}
        </div>
      </div>
      <div style={{display:"flex",gap:8}}>
        <button type="button" aria-label={`Edit ${category.name}`} onClick={onEdit} style={button("var(--border-control)", false)}>Edit</button>
        <button type="button" aria-label={`Delete ${category.name}`} onClick={onDelete} disabled={!canDelete} style={button("var(--red)", !canDelete)}>Delete</button>
      </div>
    </li>
  );
}

export default function CategorySettings() {
  const dispatch = useDispatch();
  const items = useSelector(selectCategories);
  const error = useSelector(selectCategoriesError);
  const [dialog,setDialog]   = useState(null); /* { kind: "form", category } (null category: a new one) or { kind: "delete", category } */
  const [refusal,setRefusal] = useState("");   /* why the last delete failed */

  useEffect(() => { dispatch(loadCategories()); }, [dispatch]);

  const confirmDelete = async () => {
    const { category } = dialog;
    setDialog(null);
    try {
      await dispatch(removeCategory(category.id));
    } catch (err) {
      setRefusal((err && err.message) || "The category was not deleted.");
    }
  };

  const open = (next) => { setRefusal(""); setDialog(next); };

  return (
    <div style={{maxWidth:640}}>
      <p style={{...note,margin:"0 0 16px"}}>
        A download is in the category its file name fits: the longest extension that ends the name counts. Nothing is stored with a download, so changing a category sorts the downloads you already have too.
      </p>

      {refusal && <div role="alert" style={alertBox}>{refusal}</div>}

      {items === null && !error && <div role="status" style={note}>Reading the categories…</div>}
      {items === null && error && (
        <div role="alert" style={alertBox}>
          The categories could not be read: {error}
          <div style={{marginTop:8}}>
            <button type="button" onClick={() => dispatch(loadCategories())} style={button("var(--red)", false)}>Try again</button>
          </div>
        </div>
      )}

      {items !== null && (
        <>
          {error && <div role="status" style={{...note,color:"var(--amber)",marginBottom:12}}>These may be out of date: the daemon could not be asked ({error}).</div>}
          <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:12}}>
            <button type="button" onClick={() => open({ kind: "form", category: null })} disabled={items.length >= MAX_CATEGORIES}
              style={{padding:"8px 14px",background:"var(--green-bg)",border:"1px solid var(--green)",borderRadius:6,color:"var(--green)",fontSize:11,fontWeight:700,letterSpacing:1,fontFamily:"monospace",cursor:items.length >= MAX_CATEGORIES?"default":"pointer",opacity:items.length >= MAX_CATEGORIES?0.5:1}}>
              ADD CATEGORY
            </button>
            {items.length >= MAX_CATEGORIES && <span style={note}>There are already {MAX_CATEGORIES} categories; delete one to add another.</span>}
          </div>

          {items.length === 0
            ? <div style={note}>There are no categories.</div>
            : (
              <ul aria-label="Categories" style={{padding:0,margin:0}}>
                {items.map((category) => (
                  <Row key={category.id} category={category} canDelete={items.length > 1}
                    onEdit={() => open({ kind: "form", category })} onDelete={() => open({ kind: "delete", category })} />
                ))}
              </ul>
            )}
          {items.length === 1 && <div style={note}>There has to be at least one category, so this one cannot be deleted.</div>}
        </>
      )}

      {dialog && dialog.kind === "form" && <CategoryModal category={dialog.category} onClose={() => setDialog(null)} />}
      {dialog && dialog.kind === "delete" && (
        <ConfirmModal
          title="Delete this category?"
          message={`${dialog.category.name} will be deleted. No download and no file is touched. ${afterDeleting(items, dialog.category)}`}
          confirmLabel="Delete"
          onCancel={() => setDialog(null)}
          onConfirm={confirmDelete}
        />
      )}
    </div>
  );
}
