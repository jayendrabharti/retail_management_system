import { useState, useTransition, type FormEvent } from "react";
import type { User } from "@supabase/supabase-js";
import { CheckCheckIcon, LoaderCircleIcon, PencilIcon } from "lucide-react";
import { toast } from "sonner";
import { requestProfileEmailChangeAction } from "@/actions/auth";
import { useSession } from "@/providers/SessionProvider";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

export default function UserEmail({ user }: { user: User }) {
  const { refreshSession } = useSession();
  const [email, setEmail] = useState("");
  const [requestedEmail, setRequestedEmail] = useState<string>();
  const [open, setOpen] = useState(false);
  const [working, startTransition] = useTransition();
  const pendingEmail = user.new_email || (requestedEmail !== user.email ? requestedEmail : undefined);

  function requestChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    startTransition(async () => {
      const result = await requestProfileEmailChangeAction(email);
      if (result.errorMessage) {
        toast.error(result.errorMessage);
        return;
      }
      setRequestedEmail(email.trim().toLowerCase());
      toast.success("Confirmation requested. Check your inbox.");
      await refreshSession();
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span>{user.email || "N/A"}</span>
      {user.email && user.email_confirmed_at ? (
        <Badge className="ml-2 bg-green-600"><CheckCheckIcon /> Verified</Badge>
      ) : (
        <Badge variant="outline">Unverified</Badge>
      )}
      {pendingEmail && <Badge variant="outline">Change pending</Badge>}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button variant="outline" size="icon" className="ml-auto" aria-label="Change email">
            <PencilIcon />
          </Button>
        </DialogTrigger>
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>Change email address</DialogTitle>
            <DialogDescription>
              Open the confirmation link in your new inbox. If your current inbox receives a link, open that link too.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={requestChange} className="grid gap-4">
            {pendingEmail && <p className="text-sm">Waiting for confirmation for {pendingEmail}.</p>}
            <div className="grid gap-2">
              <Label htmlFor="new-profile-email">New email address</Label>
              <Input id="new-profile-email" type="email" autoComplete="email" maxLength={254}
                value={email} onChange={(event) => setEmail(event.target.value)} required />
            </div>
            <DialogFooter>
              {pendingEmail && (
                <Button type="button" variant="outline" disabled={working} onClick={() => startTransition(refreshSession)}>
                  Refresh status
                </Button>
              )}
              <Button type="submit" disabled={working}>
                {working && <LoaderCircleIcon className="animate-spin" />}
                Send confirmation
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
