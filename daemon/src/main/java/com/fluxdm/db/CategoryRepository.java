/* FluxDM — db/CategoryRepository.java */
package com.fluxdm.db;
import com.fluxdm.model.Category;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

@Repository
public interface CategoryRepository extends JpaRepository<Category, Long> {
}
