/* FluxDM — model/Category.java
 * A category as it is stored: a name, the folder its files are offered, and the extensions that put a file in it.
 * service/CategoryService is the only thing that writes one, and it keeps these fields in the forms it documents;
 * the API shows a category as a CategoryView, with the extensions as a list. */
package com.fluxdm.model;
import jakarta.persistence.*;

@Entity
@Table(name = "categories")
public class Category {
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long   id;
    private String name;
    private String savePath;
    private String extensions;  /* canonical: lower case, leading dot, comma-separated, null for none (service/CategoryService) */

    public Long   getId()        { return id; }
    public void   setId(Long id) { this.id = id; }
    public String getName()      { return name; }
    public void   setName(String n){ this.name = n; }
    public String getSavePath()  { return savePath; }
    public void   setSavePath(String p){ this.savePath = p; }
    public String getExtensions(){ return extensions; }
    public void   setExtensions(String e){ this.extensions = e; }
}
