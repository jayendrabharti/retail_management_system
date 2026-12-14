"use client";
import { Loader2Icon, LogOutIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTransition } from "react";
import { Button } from "../ui/button";
import { createSupabaseClient } from "@/supabase/client";
import { getErrorMessage } from "@/utils/utils";
import { toast } from "sonner";
import { removeCurrentBusinessId } from "@/actions/businesses";
import { notifyWarehouseContextChange } from "@/lib/warehouse-browser-state";

export default function SignOutButton({
  className = "",
  returnTo = "/login",
}: {
  className?: string;
  returnTo?: "/login" | "/staff";
}) {
  const [signingOut, startSignOut] = useTransition();
  const supabase = createSupabaseClient();

  return (
    <Button
      onClick={() => {
        startSignOut(async () => {
          const { error } = await supabase.auth.signOut();
          if (error) {
            toast.error(getErrorMessage(error));
          } else {
            notifyWarehouseContextChange();
            try { await removeCurrentBusinessId(); }
            finally { window.location.replace(returnTo); }
          }
        });
      }}
      disabled={signingOut}
      variant={"outline"}
      className={cn(`active:scale-90 ${className}`)}
    >
      {signingOut ? (
        <Loader2Icon className="size-4 animate-spin" />
      ) : (
        <LogOutIcon className="size-4" />
      )}
      {signingOut ? "Signing Out..." : "Sign Out"}
    </Button>
  );
}
