/* FluxDM — store/categoryActions.js
 * Reading the categories, and what the user can do to them (api/categories.js).
 *
 *   await dispatch(loadCategories())         read the list: true if the daemon answered, false if not
 *   await dispatch(addCategory(draft))       make one: the category as the daemon keeps it
 *   await dispatch(changeCategory(id, draft))  change one: the same
 *   await dispatch(removeCategory(id))       delete one
 *
 * A draft is what is typed (model/categoryEdit.js). The daemon is asked first, and the store is changed from what it
 * answers, so the list never claims something that the daemon did not do. A refusal is thrown as the ApiError, for the
 * caller to show, and the list is read again: what was refused (a name that clashes, a category that is gone) says that
 * the list may not be what the daemon has, and a request that got no answer may have been done all the same. A category
 * that the daemon does not have any more is gone, as a delete asked, so that is not a failure. */
import { createCategory, deleteCategory, getCategories, updateCategory } from "../api/categories";
import { categoriesFailed, categoriesLoaded, categoryRemoved, categorySaved, readStarted } from "./categoriesSlice";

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

/* What is done with a refusal: the list is read again (that does not fail, so it is not waited for, and the refusal is
 * shown at once), and the refusal is thrown on. */
function refused(dispatch, error) {
  dispatch(loadCategories());
  throw error;
}

export const addCategory = (draft) => async (dispatch) => {
  const category = await createCategory(draft).catch((error) => refused(dispatch, error));
  dispatch(categorySaved(category));
  return category;
};

export const changeCategory = (id, draft) => async (dispatch) => {
  const category = await updateCategory(id, draft).catch((error) => refused(dispatch, error));
  dispatch(categorySaved(category));
  return category;
};

export const removeCategory = (id) => async (dispatch) => {
  await deleteCategory(id).catch((error) => {
    if (!error || error.kind !== "not_found") refused(dispatch, error);
  });
  dispatch(categoryRemoved(id));
};
