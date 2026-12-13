# Visual packing recommendations

Use the [isolated enhancement database and Auth setup](feature-workspace.md#start-the-local-services).

```powershell
Set-Location '<path-to-enhancement-checkout>'
npx.cmd --no-install prisma generate
npm.cmd run db:migrate
npm.cmd run fixture:auth
npm.cmd run dev:workspace
```

The app uses the existing `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SECRET_ROLE_KEY`. Recommendations run in a server action. The browser uses the existing OGL renderer for the 3D view.

## Enter measurements and cartons

1. As a business administrator, open **Inventory → Packing & shipments → Packing setup** and choose **Setup warehouse**. Search by **Product name or SKU** and choose **Product**.
2. Enter **Length**, **Width**, **Height**, **Dimension unit**, **Product mass**, and **Mass unit**. Set **Allowed rotation** and, where needed, **Minimum wall cushioning (mm)**, **Fragile**, or **No load above this item**. Click **Save measurements**. Measurements are shared by the product across the business.
3. Under **Box types**, choose **New box type**. Fill **Box name**, the **Internal** dimensions and **Dimension unit**, **Maximum gross mass**, **Empty box mass**, **Cushioning mass**, and **Capacity and mass unit**. Set **Cushioning on each wall (mm)** and **Approved for fragile items** as appropriate. Keep **Active box type** checked and click **Save box type**. Edit or disable a box by selecting it in **Box type**.

Dimensions accept mm, cm, or inches. Mass accepts g or kg. SEED stores whole mm and g, rounds product bounds and actual masses up, and rounds carton dimensions and capacity down. The usable space reserves the specified cushioning on all six walls. Gross mass includes products, empty box, and cushioning. A fragile item needs a compatible box and permits no load above its footprint. Other products can carry loads only within this planner’s geometric support rules.

Legacy text stays visible. For values like `8 x 4 x 3 cm`, **Use legacy dimensions** copies the three dimensions as a starting point. Unitless, missing, or malformed sizes need inspection. Legacy weight has no recorded unit. Confirm the product’s actual mass before saving.

## Recommend, inspect, and save

1. Allocate an order using **Inventory → Orders & backorders**. Open its **Packing & shipments** link, enter quantities, and click **Create draft package**.
2. Expand **Packing recommendations**, then click **Generate recommendations**. Pick a box under **Box alternatives**. The feasible result shows volume and gross mass utilization. No-fit results explain conditions such as weight, orientation, cushioning or an unsuccessful search.
3. Drag to rotate, use **Rotate left**, **Rotate right**, or **Zoom**, and click a unit in the placement table to highlight it. Coordinates are in whole millimeters from the inside lower corner. X follows length, Y follows width, and Z is vertical. If WebGL is unavailable, the table still shows the saved layout and dimensions.
4. Click **Save recommendation**. To adjust it, generate again, choose a box, and select **Edit placements manually**. Enter each unit’s coordinate and orientation and a reason, then click **Validate and save placements**. Orientations list which original axes occupy X, Y and Z. For example, `WLH` swaps the base length and width.
5. When a physical check is required or measurements are unavailable, choose **Manual override**, optionally select an **Override box**, enter an **Override reason**, and click **Record unverified override**. This records the decision with no verified geometry. Use **Saved plans → Plan revision** to inspect previous decisions and their snapshots.
6. To update quantities on an existing draft, choose **Package action → Edit draft quantities**, set positive quantities for its existing lines, and submit. Reopen **Packing recommendations** to see the stale plan. Generate a new plan after changing quantities, measurements, or box settings. To change which order lines go in a carton, create a different draft.

The estimate considers up to 40 units and 12 active cartons per warehouse. It tries a bounded deterministic placement search and prefers smaller feasible boxes. Volume utilization is total product volume divided by internal carton volume. Placement checks enforce padding, disjoint rectangular volumes, supported rotation, weight, quantity, and support by the base or one entire underlying footprint. It does not model irregular items, cushioning between items, stability under motion, or material strength.

For a local fixture, use four units of an `80 × 40 × 30 mm`, `100 g` product, with fixed orientation. The `180 × 100 × 50 mm` carton with `5 mm` wall cushioning, `50 g` empty mass, `10 g` cushioning mass, and `1000 g` gross capacity fits all four in one layer. Expect `42.7%` volume utilization and `460 g` estimated gross mass. A `35 × 35 × 40 mm` alternative explains why it is too small.

Packing view grants govern order contents and saved plan history. The Pack grant is necessary for new recommendations, saving plans, and draft quantity edits. Administrators own catalog settings. Planning and draft edits leave stock reservations, fulfillment status and dispatch unchanged. Existing package actions remain the way to pack and ship. To suspend planning, disable the box types or stop saving plans. Existing revisions and operational packing slips remain available.

Run `npm.cmd run test:packing-plans` for deterministic geometry, validation, concurrency, persistence, and access scenarios.
