"use client";

import { useEffect, useState } from "react";
import { acceptPortalInviteAction, requestPortalLinkAction } from "@/actions/customer-portal";
import { PortalForm } from "../portal-form";

export function JoinForm({ signedIn }: { signedIn: boolean }) {
  const [token, setToken] = useState<string | null>();
  useEffect(() => {
    function readInvitation() {
      const value = window.location.hash.slice(1);
      if (value) window.history.replaceState(null, "", window.location.pathname);
      setToken(/^[A-Za-z0-9_-]{43}$/.test(value) ? value : null);
    }
    readInvitation();
    window.addEventListener("hashchange", readInvitation);
    return () => window.removeEventListener("hashchange", readInvitation);
  }, []);
  if (token === undefined) return <p role="status">Reading invitation…</p>;
  if (!token) return <p role="alert">Open the complete invitation link from your seller.</p>;
  return <div className="grid gap-4" key={token}>
    <PortalForm action={requestPortalLinkAction} label="Email me a verification link">
      <input type="hidden" name="invitation" value={token} />
    </PortalForm>
    {signedIn && <PortalForm action={acceptPortalInviteAction} label="Use my signed-in email" outline>
      <input type="hidden" name="invitation" value={token} />
    </PortalForm>}
  </div>;
}

