import { z } from "zod";
import { createCategoryAction } from "@/actions/categories";
import { createProductAction } from "@/actions/products";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { currentWarehouseActor } from "@/lib/current-warehouse-access";
import prisma from "@/prisma/client";
import { CatalogForm } from "./catalog-form";

export const dynamic = "force-dynamic";
const name = z.string().trim().min(1).max(120);
const price = z.string().trim().regex(/^\d{1,9}(?:\.\d{1,2})?$/).transform(Number);

async function saveCategory(form: FormData) {
  "use server";
  const category = name.safeParse(form.get("name"));
  if (!category.success) return "Enter a category name with at most 120 characters.";
  return (await createCategoryAction({ name: category.data })).errorMessage;
}

async function saveProduct(form: FormData) {
  "use server";
  const product = z.object({
    name, sku: z.string().trim().min(1).max(80), categoryId: z.string().min(1).max(160),
    costPrice: price, sellingPrice: price, taxRate: price.pipe(z.number().max(100)),
  }).safeParse(Object.fromEntries(form));
  if (!product.success) return "Enter a product name, unique SKU, category, valid prices, and a tax rate from 0 to 100.";
  return (await createProductAction({ ...product.data, discountRate: 0, trackInventory: true })).errorMessage;
}

export default async function CatalogPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const actor = await currentWarehouseActor().catch(() => null);
  if (!actor?.isAdmin) return <div className="p-6">
    <h1 className="text-xl font-semibold">Product catalog</h1>
    <p className="mt-2">Business administration is required to manage the product catalog.</p>
  </div>;
  const { q } = await searchParams;
  const search = typeof q === "string" ? q.trim().slice(0, 80) : "";
  const scope = { businessId: actor.businessId, isActive: true };
  const [categories, products] = await Promise.all([
    prisma.category.findMany({ where: scope, select: { id: true, name: true }, orderBy: [{ name: "asc" }, { id: "asc" }] }),
    prisma.product.findMany({
      where: { ...scope, ...(search ? { OR: [{ sku: { contains: search, mode: "insensitive" } },
        { name: { contains: search, mode: "insensitive" } }] } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50, select: { id: true, sku: true, name: true },
    }),
  ]);
  return <section className="mx-auto grid max-w-5xl gap-5 p-6">
    <div className="flex items-center justify-between gap-4">
      <h1 className="text-2xl font-semibold">Product catalog</h1>
      <a href="/inventory" className="text-sm underline">Back to Inventory</a>
    </div>
    <div className="grid gap-4 md:grid-cols-2">
      <Card><CardHeader><CardTitle>Add a category</CardTitle></CardHeader><CardContent>
        <CatalogForm action={saveCategory} label="Add category">
          <label className="grid gap-1 text-sm">Category name<Input name="name" required maxLength={120} /></label>
        </CatalogForm>
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Add a stock product</CardTitle></CardHeader><CardContent>
        {categories.length ? <CatalogForm action={saveProduct} label="Add product">
          <label className="grid gap-1 text-sm">Product name<Input name="name" required maxLength={120} /></label>
          <label className="grid gap-1 text-sm">SKU<Input name="sku" required maxLength={80} /></label>
          <label className="grid gap-1 text-sm">Category
            <select name="categoryId" required className="rounded-md border border-input bg-background px-3 py-2">
              {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">Cost price<Input name="costPrice" type="number" step="0.01" min="0" required /></label>
          <label className="grid gap-1 text-sm">Selling price<Input name="sellingPrice" type="number" step="0.01" min="0" required /></label>
          <label className="grid gap-1 text-sm">Tax rate (%)<Input name="taxRate" type="number" step="0.01" min="0" max="100" defaultValue="0" required /></label>
        </CatalogForm> : <p className="text-sm text-muted-foreground">Add a category before creating a product.</p>}
      </CardContent></Card>
    </div>
    <Card><CardHeader><CardTitle>{search ? "Matching products" : "Recent products"}</CardTitle></CardHeader><CardContent className="grid gap-3">
      <form><Input name="q" type="search" aria-label="Search products by name or SKU" defaultValue={search} maxLength={80} /></form>
      {products.length ? <ul className="grid gap-2 text-sm">
        {products.map((product) => <li key={product.id}>{product.name} · {product.sku}</li>)}
      </ul> : <p className="text-sm text-muted-foreground">No matching products.</p>}
    </CardContent></Card>
  </section>;
}
