import Link from "next/link";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import prisma from "@/prisma/client";
import { requireBusinessLedger } from "@/lib/current-warehouse-access";
import { createPartyAction } from "@/actions/parties";
import { createAddressAction } from "@/actions/addresses";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PartyForms, PartyTypeAndTags } from "./party-forms";
import { readOptionalTagFields, tagRecordUrl } from "@/lib/reporting-tags";

const name = z.string().trim().min(1).max(150);
const fields = z.object({
  line1: name, city: name, state: name, zipCode: z.string().trim().min(1).max(24), country: name,
});

async function saveParty(_message: string, form: FormData) {
  "use server";
  const data = z.object({ name, type: z.enum(["CUSTOMER", "SUPPLIER", "BOTH"]) })
    .safeParse(Object.fromEntries(form));
  if (!data.success) return "Enter a name and select a party type.";
  const result = await createPartyAction({ ...data.data, customerTagValueIds: readOptionalTagFields(form, "CUSTOMER"),
    vendorTagValueIds: readOptionalTagFields(form, "VENDOR") });
  if (result.errorMessage) return result.errorMessage;
  revalidatePath("/parties");
  return "Party added.";
}

async function saveShippingAddress(_message: string, form: FormData) {
  "use server";
  const data = fields.extend({ partyId: z.string().min(1).max(160) }).safeParse(Object.fromEntries(form));
  if (!data.success) return "Select a customer and complete the shipping address.";
  const actor = await requireBusinessLedger().catch(() => null);
  if (!actor) return "Owner or administrator access is required.";
  const customer = await prisma.party.findFirst({
    where: { id: data.data.partyId, businessId: actor.businessId, isActive: true, type: { in: ["CUSTOMER", "BOTH"] } },
    select: { id: true },
  });
  if (!customer) return "Customer not found.";
  const result = await createAddressAction({ ...data.data, addressType: "SHIPPING" });
  if (result.errorMessage) return result.errorMessage;
  revalidatePath("/parties");
  return "Shipping address added.";
}

export const dynamic = "force-dynamic";

export default async function PartiesPage() {
  let businessId: string;
  try {
    ({ businessId } = await requireBusinessLedger());
  } catch {
    return <main><h1 className="text-2xl font-semibold">Parties</h1><p role="alert">Select a business where you are an owner or administrator.</p></main>;
  }
  const parties = await prisma.party.findMany({
    where: { businessId, isActive: true }, orderBy: { name: "asc" },
    select: { id: true, name: true, type: true, _count: { select: {
      addresses: { where: { addressType: "SHIPPING", isDeleted: false, businessId: null, staffId: null } },
    } } },
  });
  const customers = parties.filter((party) => party.type !== "SUPPLIER");
  const select = "h-9 w-full rounded-md border bg-background px-2";
  return <main className="mx-auto grid w-full max-w-5xl gap-5">
    <div className="flex items-center justify-between">
      <h1 className="text-2xl font-semibold">Parties</h1>
      <Button asChild variant="outline"><Link href="/bills">Open Billing</Link></Button>
    </div>
    <PartyForms title="Add customer or supplier" submit="Add party" action={saveParty}>
      <label className="grid gap-1">Name<Input name="name" required maxLength={150} /></label>
      <PartyTypeAndTags />
    </PartyForms>
    {customers.length > 0 && <PartyForms title="Add a shipping address" submit="Save shipping address" action={saveShippingAddress}>
      <label className="grid gap-1">Customer<select name="partyId" className={select} required>
        <option value="">Select a customer</option>{customers.map((party) => <option key={party.id} value={party.id}>{party.name}</option>)}
      </select></label>
      <label className="grid gap-1">Street address<Input name="line1" required maxLength={150} /></label>
      <label className="grid gap-1">City<Input name="city" required maxLength={150} /></label>
      <label className="grid gap-1">State or region<Input name="state" required maxLength={150} /></label>
      <label className="grid gap-1">Postal code<Input name="zipCode" required maxLength={24} /></label>
      <label className="grid gap-1">Country<Input name="country" required maxLength={150} /></label>
    </PartyForms>}
    <section className="grid gap-2 rounded-lg border p-4">
      <h2 className="font-semibold">Active parties</h2>
      {parties.length ? <ul className="divide-y text-sm">{parties.map((party) => <li className="py-2" key={party.id}>
        {party.name} · {party.type === "BOTH" ? "Customer and supplier" : party.type === "CUSTOMER" ? "Customer" : "Supplier"}
        {party.type !== "SUPPLIER" && " · " + party._count.addresses + " shipping address(es)"}
        <div className="flex flex-wrap gap-3">
          {party.type !== "SUPPLIER" && <Link className="underline" href={tagRecordUrl("CUSTOMER", party.id)}>Customer tags</Link>}
          {party.type !== "CUSTOMER" && <Link className="underline" href={tagRecordUrl("VENDOR", party.id)}>Vendor tags</Link>}
        </div>
      </li>)}</ul> : <p className="text-sm text-muted-foreground">No customers or suppliers yet.</p>}
    </section>
  </main>;
}
