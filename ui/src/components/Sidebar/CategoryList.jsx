/* FluxDM — Sidebar/CategoryList.jsx
 * The categories, each with the number of downloads that its file names put in it. Choosing one narrows the list of
 * downloads to it (store/selectors.js); "All downloads" lets go of the choice. Nothing is drawn until the categories
 * have been read, and a read that failed is said, with what was known kept. */
import React from "react";
import { useDispatch, useSelector } from "react-redux";
import { categoryChosen, selectCategoriesError, selectChosenId } from "../../store/categoriesSlice";
import { selectCategoryOverview } from "../../store/selectors";

function Row({ label, count, chosen, onClick }) {
  return (
    <button type="button" aria-pressed={chosen} title={label} onClick={onClick} style={{
      width:"100%",display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,padding:"7px 10px",
      background:chosen?"var(--green-bg)":"none",
      border:`1px solid ${chosen?"var(--green-line)":"transparent"}`,
      borderRadius:6,color:chosen?"var(--green)":"var(--text-dim)",
      fontSize:11,cursor:"pointer",fontFamily:"inherit",textAlign:"left",marginBottom:2
    }}>
      <span style={{minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{label}</span>
      <span style={{flexShrink:0}}>{count}</span>
    </button>
  );
}

/* onChosen: called after the user chooses, so that the app can bring the list of downloads on show. */
export default function CategoryList({ onChosen }) {
  const dispatch = useDispatch();
  const overview = useSelector(selectCategoryOverview);
  const chosenId = useSelector(selectChosenId);
  const error = useSelector(selectCategoriesError);

  if (overview === null && !error) return null;

  const choose = (id) => {
    dispatch(categoryChosen(id));
    if (onChosen) onChosen();
  };

  return (
    <section aria-labelledby="category-list-title" style={{padding:"12px 8px 0"}}>
      <div id="category-list-title" style={{fontSize:9,color:"var(--text-dim)",letterSpacing:1,padding:"0 10px 6px"}}>CATEGORIES</div>
      {overview !== null && (
        <>
          <Row label="All downloads" count={overview.total} chosen={chosenId === null} onClick={() => choose(null)} />
          {overview.rows.map(({ category, count }) => (
            <Row key={category.id} label={category.name} count={count} chosen={category.id === chosenId} onClick={() => choose(category.id)} />
          ))}
        </>
      )}
      {error && (
        <div style={{fontSize:10,color:"var(--amber)",padding:"4px 10px",lineHeight:1.4}}>
          {overview === null ? "The categories could not be read." : "These may be out of date: the daemon could not be asked."}
        </div>
      )}
    </section>
  );
}
