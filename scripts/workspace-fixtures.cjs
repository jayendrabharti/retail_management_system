const { openWorkspaceDatabase, verifyWorkspaceAuth } = require("./workspace-services.cjs");

const people = [
  { key: "owner-a", name: "Alex Fixture", phone: "+919876500001", role: "BUSINESS_OWNER" },
  { key: "employee-a", name: "Sam Fixture", phone: "+919876500002", role: "EMPLOYEE" },
  { key: "owner-b", name: "Taylor Fixture", phone: "+919876500003", role: "BUSINESS_OWNER" },
];

async function seedWorkspaceFixtures(db, scope, authUserIds) {
  return db.$transaction(async (tx) => {
    const users = {};
    for (const person of people) {
      const id = `${scope}-${person.key}`;
      const userId = authUserIds?.[person.key] ?? id;
      const user = await tx.user.upsert({
        where: { id }, update: {},
        create: { id, userId, phone: authUserIds ? person.phone : id, fullName: person.name, role: person.role },
      });
      if (user.userId !== userId) throw new Error("Fixture identity differs from the existing user");
      users[person.key] = user;
    }

    const businesses = {};
    for (const [key, members] of Object.entries({ a: ["owner-a", "employee-a"], b: ["owner-b"] })) {
      const id = `${scope}-business-${key}`;
      const ownerId = users[members[0]].id;
      const business = await tx.business.upsert({
        where: { id }, update: {},
        create: { id, ownerId, name: `Fixture Shop ${key.toUpperCase()}` },
      });
      if (business.ownerId !== ownerId) throw new Error("Fixture business owner differs");
      for (const memberKey of members) {
        const user = users[memberKey];
        await tx.businessUser.upsert({
          where: { businessId_userId: { businessId: id, userId: user.id } }, update: {},
          create: { businessId: id, userId: user.id, role: user.role },
        });
      }
      const productId = `${scope}-product-${key}`;
      const categoryId = `${scope}-category-${key}`;
      await tx.category.upsert({
        where: { id: categoryId }, update: {},
        create: { id: categoryId, businessId: id, name: "Fixture Products" },
      });
      await tx.product.upsert({
        where: { id: productId }, update: {},
        create: {
          id: productId, sku: productId, businessId: id, categoryId,
          name: `Fixture Item ${key.toUpperCase()}`, sellingPrice: 100, costPrice: 60,
          taxRate: 5, discountRate: 0, attachments: [],
        },
      });
      await tx.inventory.upsert({
        where: { productId_warehouseId: { productId, warehouseId: `default:${id}` } }, update: {},
        create: { id: `${scope}-stock-${key}`, productId, businessId: id, quantity: 10, reservedQty: 2, availableQty: 8 },
      });
      const customerId = `${scope}-customer-${key}`;
      const supplierId = `${scope}-supplier-${key}`;
      const addressId = `${scope}-shipping-${key}`;
      await tx.party.upsert({ where: { id: customerId }, update: {}, create: {
        id: customerId, businessId: id, type: "CUSTOMER", name: `Fixture Customer ${key.toUpperCase()}`,
      } });
      await tx.party.upsert({ where: { id: supplierId }, update: {}, create: {
        id: supplierId, businessId: id, type: "SUPPLIER", name: `Fixture Supplier ${key.toUpperCase()}`,
      } });
      await tx.address.upsert({ where: { id: addressId }, update: {}, create: {
        id: addressId, partyId: customerId, addressType: "SHIPPING", line1: "1 Demo Lane",
        city: "Fixture City", state: "Fixture State", zipCode: "000000", country: "India",
      } });
      businesses[key] = { id, productId, ownerId, customerId, supplierId, addressId };
    }
    return { users, businesses };
  });
}

async function seedAuthIdentities() {
  await verifyWorkspaceAuth();
  const { createClient } = require("@supabase/supabase-js");
  const client = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } },
  );
  const ids = {};
  // Resolve existing local accounts first so repeat runs do not send another OTP.
  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } },
  );
  const found = await admin.auth.admin.listUsers({ perPage: 1000 });
  if (found.error) throw found.error;
  for (const { key, phone } of people) {
    const existing = found.data.users.find((user) => user.phone?.replace(/^\+/, "") === phone.slice(1));
    if (existing) {
      ids[key] = existing.id;
      continue;
    }
    const sent = await client.auth.signInWithOtp({ phone });
    if (sent.error) throw sent.error;
    const { data, error } = await client.auth.verifyOtp({ phone, token: "123456", type: "sms" });
    if (error || !data.user) throw error ?? new Error("Local test OTP did not return a user");
    ids[key] = data.user.id;
  }
  return ids;
}

async function main() {
  const db = await openWorkspaceDatabase();
  try {
    const withAuth = process.argv[2] === "--auth";
    const authUserIds = withAuth ? await seedAuthIdentities() : undefined;
    await seedWorkspaceFixtures(db, withAuth ? "demo-local-auth" : "demo-database", authUserIds);
    console.log(`Two synthetic businesses are ready (${withAuth ? "local Auth" : "database only"}).`);
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { seedAuthIdentities, seedWorkspaceFixtures };
