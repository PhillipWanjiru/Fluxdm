/* FluxDM — model/CategoryDraft.java
 * What a client sends to make or change a category (POST and PUT /api/categories). Only these three fields are read:
 * an id in the body is ignored, the path says which category.
 *
 *   name        what the category is called
 *   savePath    the folder its files are offered, or null / "" for none (then the default folder is the one)
 *   extensions  the file extensions that put a file in it, as a list of text; none means "everything else"
 *
 * service/CategoryService says what each may hold and keeps it in one form. */
package com.fluxdm.model;

import java.util.List;

public record CategoryDraft(String name, String savePath, List<String> extensions) {}
