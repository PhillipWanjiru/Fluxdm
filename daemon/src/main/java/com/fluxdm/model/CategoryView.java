/* FluxDM — model/CategoryView.java
 * A category as the API shows it: the same fields as a CategoryDraft, in the form the service keeps them in, and the
 * id the daemon gave it. savePath is null when the category has no folder of its own; extensions is empty for the
 * category that takes the files no other one does. */
package com.fluxdm.model;

import java.util.List;

public record CategoryView(long id, String name, String savePath, List<String> extensions) {}
