/* FluxDM — hooks/useCategorySync.js
 * Reads the categories from the daemon whenever the app has a live link to it: at start, and again after every
 * reconnect (the daemon may have been restarted, or the categories changed by another client).
 * One call, at the top of the app. */
import { useEffect } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Link } from "../model/connection";
import { loadCategories } from "../store/categoryActions";

export function useCategorySync() {
  const dispatch = useDispatch();
  const live = useSelector((state) => state.connection.link === Link.LIVE);
  useEffect(() => {
    if (live) dispatch(loadCategories());
  }, [live, dispatch]);
}
