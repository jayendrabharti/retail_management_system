import Link from "next/link";
import { requestPortalLinkAction } from "@/actions/customer-portal";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PortalForm } from "../portal-form";

export default async function PortalSignIn({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return <Card className="w-full max-w-lg">
    <CardHeader><CardTitle>Customer sign-in</CardTitle></CardHeader>
    <CardContent className="grid gap-4">
      {error && <p role="alert" className="text-sm text-destructive">{error === "invite"
        ? "The invitation expired, was revoked, or does not match this email. Ask your seller for a new link."
        : "The sign-in link is invalid or expired. Request a new link and open it in this browser."}</p>}
      <PortalForm action={requestPortalLinkAction} label="Send secure sign-in link">
        <label className="grid w-full gap-1 text-sm">Email
          <Input name="email" type="email" autoComplete="email" maxLength={254} required />
        </label>
      </PortalForm>
      <p className="text-sm text-muted-foreground">First visit? Open the invitation your seller sent you.</p>
      <Link href="/login" className="text-sm underline">Staff sign-in</Link>
    </CardContent>
  </Card>;
}

