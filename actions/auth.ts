"use server";

import { createSupabaseClient } from "@/supabase/server";
import { getErrorMessage } from "@/utils/utils";
import { SignUpFormData } from "@/types/auth";
import prisma from "@/prisma/client";
import { appOrigin } from "@/lib/app-origin";
import { z } from "zod";

/**
 * Authentication Server Actions - Critical Security Component
 *
 * SECURITY CONSIDERATIONS:
 * - All user inputs are validated and sanitized
 * - Phone numbers are normalized to international format
 * - Rate limiting should be implemented at the middleware level
 * - OTP attempts should be tracked and limited
 * - Audit logging for all authentication events
 */

type LogInData = { email: string } | { phone: string };

/**
 * Sign up with phone number and OTP verification
 * SECURITY: Validates phone format and prevents duplicate registrations
 */
export const signUpAction = async (formData: SignUpFormData) => {
  try {
    // Input validation
    if (!formData.phone || !formData.full_name) {
      throw new Error("Phone number and full name are required");
    }

    // Normalize phone number to international format
    const normalizedPhone = formData.phone.startsWith("+")
      ? formData.phone
      : `+91${formData.phone}`;

    // Validate phone number format (basic validation)
    const phoneRegex = /^\+[1-9]\d{1,14}$/;
    if (!phoneRegex.test(normalizedPhone)) {
      throw new Error("Invalid phone number format");
    }

    const { auth } = await createSupabaseClient();

    const { error } = await auth.signInWithOtp({
      phone: normalizedPhone,
      options: {
        channel: "sms",
        shouldCreateUser: true,
        data: {
          full_name: formData.full_name.trim(),
          phone: normalizedPhone,
        },
      },
    });

    if (error) {
      console.error("Supabase signup error:", error);
      throw error;
    }

    return { errorMessage: null };
  } catch (error) {
    return { data: null, errorMessage: getErrorMessage(error) };
  }
};

/**
 * Verify phone OTP and create/update user in database
 * SECURITY: Atomic user creation with proper error handling
 */
export const verifyPhoneOtpAction = async (formData: {
  phone: string;
  otp: string;
}) => {
  try {
    // Input validation
    if (!formData.phone || !formData.otp) {
      throw new Error("Phone number and OTP are required");
    }

    // Validate OTP format (6 digits)
    if (!/^\d{6}$/.test(formData.otp)) {
      throw new Error("Invalid OTP format");
    }

    const { auth } = await createSupabaseClient();

    const { data, error } = await auth.verifyOtp({
      phone: formData.phone,
      token: formData.otp,
      type: "sms",
    });

    if (error) throw error;

    // Ensure user exists after verification
    if (!data.user?.id) {
      throw new Error("Authentication failed - invalid credentials");
    }

    // Atomic user creation/update
    await prisma.$transaction(async (tx) => {
      const existingUser = await tx.user.findUnique({
        where: { userId: data.user!.id },
      });

      if (!existingUser) {
        // Create new user with validated data
        await tx.user.create({
          data: {
            userId: data.user!.id,
            phone: formData.phone,
            fullName: data.user!.user_metadata?.full_name?.trim() || "",
            role: "BUSINESS_OWNER",
            lastLogIn: new Date(),
            // Set secure defaults
            isActive: true,
            isPremium: false,
            languagePreference: "english",
            currency: "INR",
            country: "india",
          },
        });
      } else {
        // Update existing user's last login
        await tx.user.update({
          where: { userId: data.user!.id },
          data: { lastLogIn: new Date() },
        });
      }
    });

    return { errorMessage: null };
  } catch (error) {
    return { data: null, errorMessage: getErrorMessage(error) };
  }
};

export const verifyEmailOtpAction = async (formData: {
  email: string;
  otp: string;
}) => {
  try {
    const { auth } = await createSupabaseClient();

    const email = emailAddress.safeParse(formData?.email);
    if (!email.success || !/^\d{6}$/.test(formData?.otp ?? "")) {
      throw new Error("Enter a valid email address and six-digit code.");
    }
    const { error } = await auth.verifyOtp({
      email: email.data,
      token: formData.otp,
      type: "email",
    });

    if (error) throw error;

    return { errorMessage: null };
  } catch (error) {
    return { errorMessage: getErrorMessage(error) };
  }
};

/**
 * Login with email or phone OTP
 * SECURITY: Validates input format and prevents unauthorized access
 */
export const loginAction = async (formData: LogInData) => {
  try {
    // Input validation
    if ("email" in formData) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(formData.email)) {
        throw new Error("Invalid email format");
      }
    } else if ("phone" in formData) {
      const phoneRegex = /^\+[1-9]\d{1,14}$/;
      if (!phoneRegex.test(formData.phone)) {
        throw new Error("Invalid phone number format");
      }
    } else {
      throw new Error("Email or phone number is required");
    }

    const { auth } = await createSupabaseClient();

    const { error } = await auth.signInWithOtp({
      ...("email" in formData ? { email: formData.email } : { phone: formData.phone }),
      options: {
        shouldCreateUser: false, // Only allow existing users to login
      },
    });

    if (error) {
      console.error("Login error:", error);
      throw error;
    }

    return { errorMessage: null };
  } catch (error) {
    return { data: null, errorMessage: getErrorMessage(error) };
  }
};

export const signOutAction = async () => {
  try {
    const { auth } = await createSupabaseClient();

    const { error } = await auth.signOut();

    if (error) throw error;
    return { data: null, errorMessage: null };
  } catch (error) {
    return { data: null, errorMessage: getErrorMessage(error) };
  }
};

const emailAddress = z.string().trim().toLowerCase().max(254).pipe(z.email());
const profileMetadata = z.strictObject({
  full_name: z.string().trim().min(1).max(150).optional(),
  image: z.string().max(2048).pipe(z.httpUrl()).optional(),
});

async function profileSession() {
  const { auth } = await createSupabaseClient();
  const { data: { user }, error } = await auth.getUser();
  if (error || !user) throw new Error("Sign in to edit your profile.");
  const account = await prisma.user.findUnique({ where: { userId: user.id }, select: { isActive: true } });
  if (!account?.isActive) throw new Error("An active staff account is required.");
  return { auth, user };
}

export const updateUserAction = async (input: unknown) => {
  try {
    const { auth } = await profileSession();
    const metadata = profileMetadata.safeParse(input);
    if (!metadata.success || !Object.values(metadata.data).some(Boolean)) throw new Error("Enter valid profile details.");
    const { error } = await auth.updateUser({ data: metadata.data });
    if (error) throw error;
    return { errorMessage: null };
  } catch (error) {
    return { errorMessage: getErrorMessage(error) };
  }
};

export const requestProfileEmailChangeAction = async (input: unknown) => {
  try {
    const { auth, user } = await profileSession();
    const email = emailAddress.safeParse(input);
    if (!email.success) throw new Error("Enter a valid email address.");
    if (email.data === user.email?.toLowerCase()) throw new Error("Enter a different email address.");
    const { error } = await auth.updateUser({ email: email.data }, { emailRedirectTo: appOrigin() + "/auth/callback" });
    if (error) throw error;
    return { errorMessage: null };
  } catch (error) {
    return { errorMessage: getErrorMessage(error) };
  }
};
