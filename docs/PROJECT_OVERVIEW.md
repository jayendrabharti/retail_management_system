# SEED project overview

SEED is a multi-business retail and warehouse application. An owner sets up a business, ledger, and warehouse, then defines products and parties. Staff receive stock, fulfill orders, and dispatch packages within the warehouses they can access. Owners and other authorized users issue documents and reconcile inventory and money. An invited customer can see the documents and shipments explicitly shared with their account.

## From stock to settlement

1. **Businesses and inventory.** Create the business and verify its owner membership, default warehouse, and opening accounts. Add warehouse grants, a product category, a stock product, and a supplier.
2. **Replenishment.** Create a replenishment purchase order and post an authorized receipt. The inventory row and movement journal record the receipt. Existing shortages can consume new availability in FIFO order.
3. **Sales and fulfillment.** Create the sale and allocate warehouse lines. Supplier-fulfilled lines have separate linked purchases, payables, and shipment updates. Warehouse staff pack allocated stock and post dispatch and delivery. A request replay shares the recorded operation rather than posting another movement.
4. **Billing.** Issue an immutable invoice snapshot from a versioned template. Publish it to an eligible customer. The payment flow updates the invoice balance and ledger after provider confirmation or authorized offline posting.
5. **Reconciliation.** Compare inventory counters with warehouse movements, reserved order quantities, supplier payables, invoice receipts, and dashboard totals. Business administrators can post manual ledger corrections with scoped source links. Tagged reports provide scoped rollups and CSV exports.

## Users and entry points

| User | Entry points | Scope |
| --- | --- | --- |
| Business owner or administrator | Businesses, Dashboard, Inventory, Billing, Analytics, Settings | Active business membership and administrator permissions govern setup and business-wide accounting. |
| Warehouse staff | Inventory, Orders, Packing, Staff PWA or native app | Warehouse grants govern view, receive, pack, and transfer operations. |
| Customer | `/portal` | Verified identity, active customer linkage, and document publication govern portal access. |
| Integration operator | Connections, Webhooks, Channels, EDI, Automations | Business permissions and provider-specific bindings govern configuration, imports, and delivery. |

Review the [architecture](ARCHITECTURE.md) for data ownership and the [feature guide](FEATURE_GUIDE.md) for configuration and acceptance limits.
