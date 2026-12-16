/* FluxDM — api/categories.js
 * The daemon's /api/categories, in terms of the UI model (model/categories.js). A failed call rejects with an
 * ApiError, whose message is fit to show. */
import { client } from "./client";
import { ApiError } from "./errors";
import { categoryFromDaemon } from "../model/categories";

export async function getCategories() {
  const { data } = await client.get("/categories");
  if (!Array.isArray(data)) {
    throw new ApiError("The daemon sent something other than a list of categories.", { kind: "protocol" });
  }
  return data.filter((c) => c && Number.isInteger(c.id) && typeof c.name === "string").map(categoryFromDaemon);
}
