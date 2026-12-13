"use client";
import { Suspense, useState, useTransition } from "react";
import { REGEXP_ONLY_DIGITS_AND_CHARS } from "input-otp";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "@/components/ui/input-otp";
import { useSearchParams } from "next/navigation";
import { verifyPhoneOtpAction } from "@/actions/auth";
import { Button } from "@/components/ui/button";
function VerifyPhoneForm() {
  const searchParams = useSearchParams();
  const phone = searchParams.get("phone");
  const [otp, setOtp] = useState("");
  const [verifying, startVerifyingTransition] = useTransition();

  const verify = () => {
    if (!(phone && otp)) return;
    startVerifyingTransition(async () => {
      const { errorMessage } = await verifyPhoneOtpAction({ phone, otp });
      if (errorMessage) {
        alert(errorMessage);
        return;
      }
      window.location.replace("/dashboard/select-business");
    });
  };

  return (
    <div className="flex flex-col space-y-4 bg-background p-5 rounded-lg border border-border m-2 w-max">
      <h2 className="text-2xl font-bold mb-4 mx-auto">Verify Phone Number</h2>
      <span className="mx-auto text-muted-foreground">
        OTP has been sent to +{phone}
      </span>

      <div className="w-max mx-auto">
        <InputOTP
          value={otp}
          onChange={(otp) => setOtp(otp)}
          maxLength={6}
          pattern={REGEXP_ONLY_DIGITS_AND_CHARS}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              verify();
            }
          }}
        >
          <InputOTPGroup>
            <InputOTPSlot index={0} />
            <InputOTPSlot index={1} />
            <InputOTPSlot index={2} />
            <InputOTPSlot index={3} />
            <InputOTPSlot index={4} />
            <InputOTPSlot index={5} />
          </InputOTPGroup>
        </InputOTP>
      </div>

      <Button onClick={verify} disabled={verifying}>
        {verifying ? "Verifying ..." : "Verify"}
      </Button>
    </div>
  );
}

export default function VerifyPage() {
  return (
    <Suspense fallback={<p>Loading verification…</p>}>
      <VerifyPhoneForm />
    </Suspense>
  );
}
