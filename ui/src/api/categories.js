/* FluxDM — api/categories.js
 * The daemon's /api/categories, in terms of the UI model (model/categories.js). A failed call rejects with an ApiError,
 * whose message is fit to show: for a refusal it is the daemon's own words (400 for a request it will not accept, 404
 * for a category it does not have, 409 for one that clashes with the others). */
import { client } from "./client";
import { ApiError } from "./errors";
import { categoryFromDaemon } from "../model/categories";
import { categoryToDaemon } from "../model/categoryEdit";

const isCategory = (c) => Boolean(c) && Number.isInteger(c.id) && typeof c.name === "string";

export async function getCategories() {
  const { data } = await client.get("/categories");
  if (!Array.isArray(data)) {
    throw new ApiError("The daemon sent something other than a list of categories.", { kind: "protocol" });
  }
  return data.filter(isCategory).map(categoryFromDaemon);
}

/* The category that a write answers with. */
function saved(data) {
  if (!isCategory(data)) throw new ApiError("The daemon sent something other than a category.", { kind: "protocol" });
  return categoryFromDaemon(data);
}

/* draft: what is typed, { name, folder, extensions } (model/categoryEdit.js). The answer is the category as the daemon
 * keeps it: its name, folder and extensions are in the daemon's one form, not as they were typed. */
export const createCategory = async (draft) => saved((await client.post("/categories", categoryToDaemon(draft))).data);

export const updateCategory = async (id, draft) => saved((await client.put(`/categories/${id}`, categoryToDaemon(draft))).data);

export const deleteCategory = async (id) => {
  await client.delete(`/categories/${id}`);
};
