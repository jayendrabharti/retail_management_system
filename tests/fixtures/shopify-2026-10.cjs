const ids = {
  shop: "gid://shopify/Shop/100", variant: "gid://shopify/ProductVariant/200",
  inventory: "gid://shopify/InventoryItem/300", location: "gid://shopify/Location/400",
  order: "gid://shopify/Order/500", line: "gid://shopify/LineItem/600",
  fulfillmentOrder: "gid://shopify/FulfillmentOrder/700", fulfillmentLine: "gid://shopify/FulfillmentOrderLineItem/800",
  fulfillment: "gid://shopify/Fulfillment/900",
};
const pageInfo = { hasNextPage: false, endCursor: null };
const cash = (amount, currencyCode = "INR") => ({
  shopMoney: { amount, currencyCode }, presentmentMoney: { amount, currencyCode },
});
function order({ quantity = 3, discount = "5.01", tax = "4.37", shipping = "8.50", total = "76.89",
  updatedAt = new Date(Date.now() - 30000).toISOString(), ...overrides } = {}) {
  return {
    id: ids.order, name: "#500", createdAt: new Date(Date.now() - 90000).toISOString(), updatedAt, cancelledAt: null,
    confirmed: true, taxesIncluded: false, currencyCode: "INR", displayFinancialStatus: "PAID", displayFulfillmentStatus: "UNFULFILLED",
    customer: { id: "gid://shopify/Customer/123" },
    currentTotalPriceSet: cash(total), currentTotalDiscountsSet: cash(discount), currentTotalTaxSet: cash(tax),
    currentShippingPriceSet: cash(shipping),
    shippingAddress: { name: "Dev Shopper", address1: "14 Fixture Way", address2: null,
      city: "Fixture city", province: "Fixture province", zip: "000001", country: "India" },
    lineItems: { pageInfo, nodes: [{
      id: ids.line, quantity, currentQuantity: quantity, requiresShipping: true, sku: "DEV-ITEM", variant: { id: ids.variant },
      originalUnitPriceSet: cash("23.01"), originalTotalSet: cash((23.01 * quantity).toFixed(2)),
      discountAllocations: [{ allocatedAmountSet: cash(discount) }], taxLines: [{ rate: 0.068, priceSet: cash(tax) }],
    }] },
    fulfillmentOrders: { pageInfo, nodes: [{ status: "OPEN", assignedLocation: { location: { id: ids.location } } }] },
    ...overrides,
  };
}
function remoteFulfillment(tracking = "DEV-TRACK", company = "Fixture Carrier") {
  return { id: ids.fulfillment, status: "SUCCESS", location: { id: ids.location }, trackingInfo: [{ number: tracking, company }],
    fulfillmentLineItems: { pageInfo, nodes: [{ quantity: 3, lineItem: { id: ids.line } }] } };
}
module.exports = { ids, pageInfo, cash, order, remoteFulfillment };
