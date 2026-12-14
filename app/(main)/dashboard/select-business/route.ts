import { NextResponse } from "next/server";
import { getBusinessesAction, getCurrentBusinessId, setCurrentBusinessId } from "@/actions/businesses";

export async function GET() {
  const { data: businesses } = await getBusinessesAction();
  let location = "/businesses";
  if (businesses?.length) {
    const selected = await getCurrentBusinessId();
    const business = businesses.find(({ id }) => id === selected) ?? businesses[0];
    await setCurrentBusinessId({ id: business.id });
    location = "/dashboard";
  }
  return new NextResponse(null, {
    status: 303, headers: { Location: location, "Cache-Control": "private, no-store" },
  });
}
