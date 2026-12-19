/* FluxDM — api/CategoryController.java
 * The categories (service/CategoryService says what they may hold):
 *
 *   GET    /api/categories        all of them, in the order they were made
 *   POST   /api/categories        make one: {"name": "Video", "savePath": "~/Videos", "extensions": [".mp4", ".mkv"]}
 *   PUT    /api/categories/{id}   change one; the body is the same, and replaces what was there
 *   DELETE /api/categories/{id}   delete one (never the last)
 *
 * A category comes back as {"id", "name", "savePath", "extensions"}. A refusal is a 400, a 404 or a 409 with
 * {"error": "..."} (api/ApiExceptionHandler). */
package com.fluxdm.api;
import com.fluxdm.model.CategoryDraft;
import com.fluxdm.model.CategoryView;
import com.fluxdm.service.CategoryService;
import org.springframework.web.bind.annotation.*;
import java.util.List;

@RestController
@RequestMapping("/api/categories")
public class CategoryController {

    private final CategoryService categoryService;

    public CategoryController(CategoryService categoryService) {
        this.categoryService = categoryService;
    }

    @GetMapping
    public List<CategoryView> getAll() { return categoryService.list(); }

    @PostMapping
    public CategoryView create(@RequestBody CategoryDraft draft) { return categoryService.create(draft); }

    @PutMapping("/{id}")
    public CategoryView update(@PathVariable long id, @RequestBody CategoryDraft draft) { return categoryService.update(id, draft); }

    @DeleteMapping("/{id}")
    public void delete(@PathVariable long id) { categoryService.delete(id); }
}
