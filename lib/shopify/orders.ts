import "server-only";

import { Decimal } from "@prisma/client/runtime/client";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import type { ProviderCredential } from "@/lib/connections/provider";
import { channelEventSchema, type ChannelEvent } from "@/lib/channels/contracts";
import { gid, shopifyGraph } from "@/lib/shopify/client";

export const pageInfo = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() });
const connection = <T>(node: z.ZodType<T>) => z.object({ nodes: z.array(node), pageInfo });
const cash = z.object({ amount: z.string().regex(/^\d+(\.\d+)?$/), currencyCode: z.string() });
const money = z.object({ shopMoney: cash, presentmentMoney: cash.optional() });
const shopDate = z.string().datetime({ offset: true });
const moneyFields = "{ shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }";
const totals = ["currentTotalPriceSet", "currentTotalDiscountsSet", "currentTotalTaxSet", "currentShippingPriceSet"] as const;
const orderLine = z.object({
  id: gid("LineItem"), quantity: z.number().int().nonnegative(), currentQuantity: z.number().int().nonnegative(),
  requiresShipping: z.boolean(), sku: z.string().nullable(), variant: z.object({ id: gid("ProductVariant") }).nullable(),
  originalUnitPriceSet: money, originalTotalSet: money,
  discountAllocations: z.array(z.object({ allocatedAmountSet: money })),
  taxLines: z.array(z.object({ rate: z.number(), priceSet: money })),
});
const assignedLocation = z.object({ status: z.string(), assignedLocation: z.object({ location: z.object({ id: gid("Location") }).nullable() }) });

export const shopifyOrderSchema = z.object({
  id: gid("Order"), name: z.string(), createdAt: shopDate, updatedAt: shopDate, cancelledAt: shopDate.nullable(),
  confirmed: z.boolean(), taxesIncluded: z.boolean(), currencyCode: z.string(), displayFinancialStatus: z.string().nullable(),
  displayFulfillmentStatus: z.string(), customer: z.object({ id: gid("Customer") }).nullable().optional(),
  currentTotalPriceSet: money, currentTotalDiscountsSet: money, currentTotalTaxSet: money, currentShippingPriceSet: money,
  shippingAddress: z.object({
    name: z.string().nullable(), address1: z.string().nullable(), address2: z.string().nullable(),
    city: z.string().nullable(), province: z.string().nullable(), zip: z.string().nullable(), country: z.string().nullable(),
  }).nullable(),
  lineItems: connection(orderLine), fulfillmentOrders: connection(assignedLocation),
});
export type ShopifyOrder = z.infer<typeof shopifyOrderSchema>;

export const ORDER_QUERY = `query SeedOrder($id: ID!) {
  order(id: $id) {
    id name createdAt updatedAt cancelledAt confirmed taxesIncluded currencyCode displayFinancialStatus displayFulfillmentStatus
    ${totals.map((name) => name + " " + moneyFields).join(" ")}
    shippingAddress { name address1 address2 city province zip country }
    lineItems(first: 31) {
      pageInfo { hasNextPage endCursor }
      nodes { id quantity currentQuantity requiresShipping sku variant { id }
        originalUnitPriceSet ${moneyFields} originalTotalSet ${moneyFields}
        discountAllocations { allocatedAmountSet ${moneyFields} }
        taxLines { rate priceSet ${moneyFields} }
      }
    }
    fulfillmentOrders(first: 11) {
      pageInfo { hasNextPage endCursor }
      nodes { status assignedLocation { location { id } } }
    }
  }
}`;

const list = z.object({ orders: z.object({
  pageInfo, edges: z.array(z.object({ cursor: z.string().min(1), node: z.object({ id: gid("Order"), updatedAt: shopDate }) })),
}) });

export function readShopifyOrder(businessId: string, credential: ProviderCredential, id: string) {
  return shopifyGraph(businessId, credential, ORDER_QUERY, { id: gid("Order").parse(id) }, z.object({ order: shopifyOrderSchema.nullable() }));
}

export function shopifyOrderPage(businessId: string, credential: ProviderCredential, from: Date, through: Date, cursor: string | null) {
  const query = "updated_at:>='" + from.toISOString() + "' updated_at:<='" + through.toISOString() + "'";
  return shopifyGraph(businessId, credential,
    "query SeedOrderPage($after: String, $query: String!) { orders(first: 1, after: $after, sortKey: UPDATED_AT, query: $query) { edges { cursor node { id updatedAt } } pageInfo { hasNextPage endCursor } } }",
    { after: cursor, query }, list);
}

type Normalized = { updatedAt: Date; snapshot: Prisma.InputJsonObject; event: Omit<ChannelEvent, "eventId" | "revision"> };
class Review extends Error { constructor(readonly code: string, message: string) { super(message); } }

export function normalizeShopifyOrder(order: ShopifyOrder, alreadyImported: boolean): Normalized {
  const stamp = new Date(order.updatedAt);
  const snapshot = order satisfies Prisma.InputJsonObject;
  const base = { version: 1 as const, orderId: order.id };
  const outcome = (event: Normalized["event"]): Normalized => ({ updatedAt: stamp, snapshot, event });
  if (order.cancelledAt) return outcome({ ...base, status: "CANCELLED" });
  try {
    if (!order.confirmed) throw new Review("SHOPIFY_UNCONFIRMED", "Shopify has not confirmed this order yet");
    if (!alreadyImported && !["UNFULFILLED", "ON_HOLD", "SCHEDULED"].includes(order.displayFulfillmentStatus)) {
      throw new Review("SHOPIFY_ALREADY_FULFILLED", "This Shopify order already has fulfillment activity. Review it before creating local demand");
    }
    if (order.lineItems.pageInfo.hasNextPage || order.fulfillmentOrders.pageInfo.hasNextPage ||
        order.lineItems.nodes.length > 30) throw new Review("SHOPIFY_ORDER_LIMIT", "Review this large Shopify order before importing");
    const active = order.fulfillmentOrders.nodes.filter((entry) => !["CANCELLED", "INCOMPLETE"].includes(entry.status));
    if (active.some((entry) => !entry.assignedLocation.location)) throw new Review("LOCATION", "Shopify has not assigned all fulfillment locations yet");
    const locations = new Set(active.map((entry) => entry.assignedLocation.location?.id));
    const [locationId] = locations;
    if (locations.size !== 1 || !locationId) throw new Review("LOCATION", "Shopify must route this order to one mapped location before import");
    if (active.some((entry) => ["ON_HOLD", "SCHEDULED"].includes(entry.status))) {
      throw new Review("SHOPIFY_ORDER_HOLD", "Shopify has held or scheduled the fulfillment. Review routing before import");
    }
    if (order.taxesIncluded) throw new Review("SHOPIFY_TAX_INCLUDED", "This tax-inclusive order needs an accounting review");
    const address = order.shippingAddress;
    if (!address?.name || !address.address1 || !address.city || !address.country) {
      throw new Review("SHOPIFY_ADDRESS", "Shopify did not return a complete shipping address. Check the order and protected customer data access");
    }
    const value = (field: z.infer<typeof money>) => {
      if (field.shopMoney.currencyCode !== order.currencyCode) throw new Review("CURRENCY", "Shopify returned mixed shop currencies");
      const amount = new Decimal(field.shopMoney.amount);
      if (amount.decimalPlaces() > 2) throw new Review("SHOPIFY_MONEY", "The exact Shopify amounts cannot be represented at two decimal places");
      return amount;
    };
    let discount = new Decimal(0), tax = new Decimal(0), subtotal = new Decimal(0);
    const lines = order.lineItems.nodes.filter((line) => line.currentQuantity > 0).map((line) => {
      if (!line.requiresShipping || !line.variant) throw new Review("SKU", "A Shopify line has no tracked shippable variant");
      if (line.quantity !== line.currentQuantity) throw new Review("SHOPIFY_ADJUSTED_MONEY", "Shopify reports refunded or removed units with historical line amounts. Review this revision without estimating tax or discount");
      const gross = value(line.originalTotalSet);
      const lineDiscount = line.discountAllocations.reduce((sum, item) => sum.plus(value(item.allocatedAmountSet)), new Decimal(0));
      const lineTax = line.taxLines.reduce((sum, item) => sum.plus(value(item.priceSet)), new Decimal(0));
      if (lineDiscount.gt(gross)) throw new Review("SHOPIFY_TOTAL", "The source discount exceeds the line subtotal");
      subtotal = subtotal.plus(gross); discount = discount.plus(lineDiscount); tax = tax.plus(lineTax);
      return { lineId: line.id, sku: line.variant.id, quantity: line.currentQuantity,
        unitPrice: value(line.originalUnitPriceSet).toFixed(2), taxRate: "0", discountRate: "0",
        sourceAmounts: { quantity: line.currentQuantity, subtotal: gross.toFixed(2), discount: lineDiscount.toFixed(2), tax: lineTax.toFixed(2) },
      };
    });
    const shipping = value(order.currentShippingPriceSet);
    const total = value(order.currentTotalPriceSet);
    if (!lines.length || !discount.eq(value(order.currentTotalDiscountsSet)) || !tax.eq(value(order.currentTotalTaxSet)) ||
        !subtotal.minus(discount).plus(tax).plus(shipping).eq(total)) {
      throw new Review("SHOPIFY_TOTAL", "Shopify’s totals include charges, discounts or taxes outside the supported line breakdown. Review without repricing");
    }
    const normalized = channelEventSchema.safeParse({
      ...base, eventId: "validation", revision: 1, status: "CONFIRMED", order: {
        locationId, externalCustomerId: order.customer?.id, currency: order.currencyCode,
        orderedAt: order.createdAt, shippingAmount: shipping.toFixed(2), declaredTotal: total.toFixed(2),
        shipping: { name: address.name, line1: address.address1, line2: address.address2 || undefined,
          city: address.city, region: address.province || undefined, postalCode: address.zip || undefined, country: address.country },
        lines,
      },
    });
    if (!normalized.success) throw new Review("SHOPIFY_ORDER_SHAPE", "Shopify returned an order outside SEED’s supported import limits");
    const { order: ready } = normalized.data;
    return outcome({ ...base, status: "CONFIRMED", order: ready });
  } catch (error) {
    if (!(error instanceof Review)) throw error;
    return outcome({ ...base, status: "SHOPIFY_REVIEW", providerIssue: { code: error.code, message: error.message } });
  }
}

export async function catalogPage(businessId: string, credential: ProviderCredential, vars: {
  variantsAfter: string | null; locationsAfter: string | null; search: string | null; variants: boolean; locations: boolean;
}) {
  const schema = z.object({
    productVariants: connection(z.object({ id: gid("ProductVariant"), sku: z.string().nullable(),
      displayName: z.string(), inventoryItem: z.object({ id: gid("InventoryItem"), tracked: z.boolean() }) })).optional(),
    locations: connection(z.object({ id: gid("Location"), name: z.string(), isActive: z.boolean() })).optional(),
  });
  return shopifyGraph(businessId, credential, `query SeedCatalog($variantsAfter: String, $locationsAfter: String, $search: String, $variants: Boolean!, $locations: Boolean!) {
    productVariants(first: 25, after: $variantsAfter, query: $search) @include(if: $variants) {
      nodes { id sku displayName inventoryItem { id tracked } } pageInfo { hasNextPage endCursor }
    }
    locations(first: 25, after: $locationsAfter) @include(if: $locations) {
      nodes { id name isActive } pageInfo { hasNextPage endCursor }
    }
  }`, vars, schema);
}
