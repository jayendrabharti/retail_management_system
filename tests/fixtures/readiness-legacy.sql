-- Synthetic data for the schema immediately before the warehouse enhancement.
BEGIN;
INSERT INTO users (id, "userId", phone, role, "updatedAt") VALUES
  ('legacy-owner-a', 'legacy-auth-a', 'fixture-a', 'BUSINESS_OWNER', now()),
  ('legacy-owner-b', 'legacy-auth-b', 'fixture-b', 'BUSINESS_OWNER', now());
INSERT INTO businesses (id, name, "ownerId", "updatedAt") VALUES
  ('legacy-a', 'Legacy Shop A', 'legacy-owner-a', now()),
  ('legacy-b', 'Legacy Shop B', 'legacy-owner-b', now());
INSERT INTO business_users (id, "businessId", "userId", role) VALUES
  ('legacy-member-a', 'legacy-a', 'legacy-owner-a', 'BUSINESS_OWNER'),
  ('legacy-member-b', 'legacy-b', 'legacy-owner-b', 'BUSINESS_OWNER');
INSERT INTO categories (id, name, "businessId", "updatedAt") VALUES
  ('legacy-cat-a', 'Legacy items', 'legacy-a', now()), ('legacy-cat-b', 'Legacy items', 'legacy-b', now());
INSERT INTO products (id, name, sku, "categoryId", "businessId", "costPrice", "sellingPrice", "taxRate", "discountRate", "updatedAt") VALUES
  ('legacy-item-a', 'Legacy item A', 'LEG-A', 'legacy-cat-a', 'legacy-a', 50, 100, 0, 0, now()),
  ('legacy-item-b', 'Legacy item B', 'LEG-B', 'legacy-cat-b', 'legacy-b', 30, 60, 0, 0, now());
INSERT INTO inventory (id, "productId", "businessId", quantity, "reservedQty", "availableQty", "updatedAt") VALUES
  ('legacy-stock-a', 'legacy-item-a', 'legacy-a', 15, 3, 12, now()),
  ('legacy-stock-b', 'legacy-item-b', 'legacy-b', 12, 4, 7, now()); -- One pre-existing mismatch.
INSERT INTO parties (id, name, type, "businessId", balance, "updatedAt") VALUES
  ('legacy-customer', 'Fixture customer', 'CUSTOMER', 'legacy-a', 100, now()),
  ('legacy-supplier', 'Fixture supplier', 'SUPPLIER', 'legacy-a', 750, now());
INSERT INTO addresses (id, "partyId", "addressType", line1, city, state, "zipCode", country, "updatedAt") VALUES
  ('legacy-address', 'legacy-customer', 'SHIPPING', '1 Legacy Lane', 'Fixture City', 'Fixture State', '000000', 'India', now());
INSERT INTO quotations (id, "businessId", "partyId", status, subtotal, "totalAmount", "updatedAt") VALUES
  ('legacy-quote', 'legacy-a', 'legacy-customer', 'CONVERTED', 200, 200, now());
INSERT INTO quotation_items (id, "quotationId", "productId", quantity, "unitPrice", "totalPrice") VALUES
  ('legacy-quote-line', 'legacy-quote', 'legacy-item-a', 2, 100, 200);
INSERT INTO sales (id, "businessId", "partyId", "quotationId", "invoiceNumber", status, subtotal, "totalAmount", "paidAmount", "balanceAmount", "updatedAt") VALUES
  ('legacy-sale', 'legacy-a', 'legacy-customer', 'legacy-quote', 'LEGACY-INV-A', 'SHIPPED', 200, 200, 100, 100, now());
INSERT INTO sale_items (id, "saleId", "productId", quantity, "unitPrice", "totalPrice") VALUES
  ('legacy-sale-line', 'legacy-sale', 'legacy-item-a', 2, 100, 200);
INSERT INTO purchases (id, "businessId", "partyId", "invoiceNumber", status, subtotal, "totalAmount", "balanceAmount", "updatedAt") VALUES
  ('legacy-purchase', 'legacy-a', 'legacy-supplier', 'LEGACY-PO-A', 'RECEIVED', 750, 750, 750, now());
INSERT INTO purchase_items (id, "purchaseId", "productId", quantity, "unitPrice", "totalPrice") VALUES
  ('legacy-purchase-line', 'legacy-purchase', 'legacy-item-a', 15, 50, 750);
INSERT INTO stock_movements (id, "businessId", "productId", type, quantity, reference) VALUES
  ('legacy-opening-a', 'legacy-a', 'legacy-item-a', 'IN', 2, 'Opening count'),
  ('legacy-receipt-a', 'legacy-a', 'legacy-item-a', 'IN', 15, 'legacy-purchase'),
  ('legacy-out-a', 'legacy-a', 'legacy-item-a', 'OUT', 2, 'legacy-sale'),
  ('legacy-transfer-a', 'legacy-a', 'legacy-item-a', 'TRANSFER', 3, 'Historical text-only transfer'),
  ('legacy-opening-b', 'legacy-b', 'legacy-item-b', 'IN', 12, 'Opening count');
INSERT INTO accounts (id, "businessId", name, "accountType", balance, "updatedAt") VALUES
  ('legacy-cash', 'legacy-a', 'Cash', 'CASH', 100, now()),
  ('legacy-revenue', 'legacy-a', 'Revenue', 'REVENUE', 200, now()),
  ('legacy-receivable', 'legacy-a', 'Receivable', 'ACCOUNTS_RECEIVABLE', 100, now()),
  ('legacy-payable', 'legacy-a', 'Payable', 'ACCOUNTS_PAYABLE', 750, now()),
  ('legacy-inventory', 'legacy-a', 'Inventory', 'INVENTORY', 750, now());
INSERT INTO transactions (id, "businessId", description, amount, type, reference, "debitAccountId", "creditAccountId", "saleId", "partyId", "updatedAt") VALUES
  ('legacy-revenue-entry', 'legacy-a', 'Invoice', 200, 'SALE', 'LEGACY-INV-A', 'legacy-receivable', 'legacy-revenue', 'legacy-sale', 'legacy-customer', now()),
  ('legacy-receipt-entry', 'legacy-a', 'Receipt', 100, 'RECEIPT', 'LEGACY-PMT-A', 'legacy-cash', 'legacy-receivable', 'legacy-sale', 'legacy-customer', now());
INSERT INTO transactions (id, "businessId", description, amount, type, reference, "debitAccountId", "creditAccountId", "purchaseId", "partyId", "updatedAt") VALUES
  ('legacy-purchase-entry', 'legacy-a', 'Purchase', 750, 'PURCHASE', 'LEGACY-PO-A', 'legacy-inventory', 'legacy-payable', 'legacy-purchase', 'legacy-supplier', now());
COMMIT;
