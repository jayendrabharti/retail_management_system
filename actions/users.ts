import "server-only";

import prisma from "@/prisma/client";
import { User, UserRole } from "@prisma/client";
import { createSupabaseClient } from "@/supabase/server";
import { getErrorMessage } from "@/utils/utils";
import { revalidatePath } from "next/cache";
import { resolveWarehouseActor } from "@/lib/warehouse-access";

// Types
interface CreateUserData {
  userId: string;
  phone: string;
  email?: string;
  fullName?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  profileImage?: string;
  role?: UserRole;
  languagePreference?: string;
  currency?: string;
  country?: string;
}

interface UpdateUserData {
  id: string;
  phone?: string;
  email?: string;
  fullName?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  profileImage?: string;
  role?: UserRole;
  languagePreference?: string;
  currency?: string;
  country?: string;
  isActive?: boolean;
  isPremium?: boolean;
  premiumTier?: string;
  premiumExpiresAt?: Date;
}

interface UserResult {
  data: User | null;
  errorMessage: string | null;
}

interface UsersResult {
  data: User[] | null;
  errorMessage: string | null;
}

async function requireActiveUser() {
  const { auth } = await createSupabaseClient();
  const { data: { user }, error } = await auth.getUser();
  if (error || !user) throw new Error("Sign in to access user records");
  const actor = await prisma.user.findUnique({ where: { userId: user.id } });
  if (!actor?.isActive) throw new Error("User access denied");
  return actor;
}

async function requirePlatformAdmin() {
  const actor = await requireActiveUser();
  if (actor.role !== "SUPER_ADMIN") throw new Error("User access denied");
}

// Get current user
export const getCurrentUserAction = async (): Promise<UserResult> => {
  try {
    const actor = await requireActiveUser();
    const user = await prisma.user.findUnique({
      where: { id: actor.id },
      include: { businessUsers: { where: { isActive: true, business: { isActive: true } }, include: { business: true } },
        ownedBusinesses: { where: { isActive: true } } },
    });

    return {
      data: user,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Create user
export const createUserAction = async (
  userData: CreateUserData,
): Promise<UserResult> => {
  try {
    await requirePlatformAdmin();
    const user = await prisma.user.create({
      data: {
        ...userData,
        lastLogIn: new Date(),
      },
    });

    revalidatePath("/");
    return {
      data: user,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Update user
export const updateUserAction = async (
  userData: UpdateUserData,
): Promise<UserResult> => {
  try {
    await requirePlatformAdmin();
    const { id, ...updateData } = userData;

    const user = await prisma.user.update({
      where: { id },
      data: updateData,
    });

    revalidatePath("/");
    return {
      data: user,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Get user by ID
export const getUserByIdAction = async (id: string): Promise<UserResult> => {
  try {
    const actor = await requireActiveUser();
    if (actor.id !== id && actor.role !== "SUPER_ADMIN") throw new Error("User access denied");
    const user = await prisma.user.findUnique({
      where: { id },
      include: {
        businessUsers: {
          include: {
            business: true,
          },
        },
        ownedBusinesses: true,
      },
    });

    return {
      data: user,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Get users by business
export const getUsersByBusinessAction = async (
  businessId: string,
): Promise<UsersResult> => {
  try {
    const actor = await requireActiveUser();
    const scope = await resolveWarehouseActor(prisma, actor.userId, businessId);
    if (!scope.isAdmin) throw new Error("User access denied");
    const users = await prisma.user.findMany({
      where: {
        OR: [
          { ownedBusinesses: { some: { id: businessId } } },
          { businessUsers: { some: { businessId: businessId } } },
        ],
      },
      include: {
        businessUsers: {
          where: { businessId },
          include: {
            business: true,
          },
        },
      },
    });

    return {
      data: users,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Update user last login
export const updateUserLastLoginAction = async (
  userId: string,
): Promise<UserResult> => {
  try {
    const actor = await requireActiveUser();
    if (actor.userId !== userId) throw new Error("User access denied");
    const user = await prisma.user.update({
      where: { userId },
      data: { lastLogIn: new Date() },
    });

    return {
      data: user,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Activate/Deactivate user
export const toggleUserStatusAction = async (
  id: string,
): Promise<UserResult> => {
  try {
    await requirePlatformAdmin();
    const currentUser = await prisma.user.findUnique({
      where: { id },
      select: { isActive: true },
    });

    if (!currentUser) {
      throw new Error("User not found");
    }

    const user = await prisma.user.update({
      where: { id },
      data: { isActive: !currentUser.isActive },
    });

    revalidatePath("/");
    return {
      data: user,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Update premium status
export const updatePremiumStatusAction = async (
  id: string,
  isPremium: boolean,
  premiumTier?: string,
  premiumExpiresAt?: Date,
): Promise<UserResult> => {
  try {
    await requirePlatformAdmin();
    const user = await prisma.user.update({
      where: { id },
      data: {
        isPremium,
        premiumTier,
        premiumExpiresAt,
      },
    });

    revalidatePath("/");
    return {
      data: user,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};
