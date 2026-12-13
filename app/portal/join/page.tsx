import { portalIdentity } from "@/lib/customer-portal/identity";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { JoinForm } from "./join-form";

export default async function PortalJoin() {
  return <Card className="w-full max-w-lg">
    <CardHeader><CardTitle>Accept customer invitation</CardTitle></CardHeader>
    <CardContent><JoinForm signedIn={!!await portalIdentity()} /></CardContent>
  </Card>;
}

