/* FluxDM — store/categoryActions.js
 * Reading the categories (api/categories.js). */
import { getCategories } from "../api/categories";
import { categoriesFailed, categoriesLoaded, readStarted } from "./categoriesSlice";

/* Asks the daemon for the categories. Resolves to whether it answered; a failure is not thrown, because there is
 * nothing to do about it here: what was known stays, the sidebar says that the read failed, and the list is read
 * again on the next connection. (An answer that comes after another read has started is not used, see the slice.) */
export const loadCategories = () => async (dispatch, getState) => {
  dispatch(readStarted());
  const { version } = getState().categories;
  try {
    const items = await getCategories();
    dispatch(categoriesLoaded({ items, version }));
    return true;
  } catch (error) {
    dispatch(categoriesFailed({ message: (error && error.message) || "unknown error", version }));
    return false;
  }
};
