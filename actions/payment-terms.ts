import "server-only";

import prisma from "@/prisma/client";
import { PaymentTerm } from "@prisma/client";
import { getCurrentBusinessId } from "./businesses";
import { requireBusinessLedger } from "@/lib/current-warehouse-access";
import { lockBusinessStock } from "@/lib/warehouse-access";
import { getErrorMessage } from "@/utils/utils";
import { revalidatePath } from "next/cache";

// Types
interface CreatePaymentTermData {
  name: string;
  description?: string;
  daysNet?: number;
  discountDays?: number;
  discountPercent?: number;
}

interface UpdatePaymentTermData {
  id: string;
  name?: string;
  description?: string;
  daysNet?: number;
  discountDays?: number;
  discountPercent?: number;
  isActive?: boolean;
}

interface PaymentTermResult {
  data: PaymentTerm | null;
  errorMessage: string | null;
}

interface PaymentTermsResult {
  data: PaymentTerm[] | null;
  errorMessage: string | null;
}

// Get all payment terms for current business
export const getPaymentTermsAction = async (): Promise<PaymentTermsResult> => {
  try {
    const businessId = await getCurrentBusinessId();
    if (!businessId) {
      throw new Error("No business selected");
    }

    const paymentTerms = await prisma.paymentTerm.findMany({
      where: {
        businessId,
        isActive: true,
      },
      orderBy: { name: "asc" },
    });

    return {
      data: paymentTerms,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Create payment term
export const createPaymentTermAction = async (
  paymentTermData: CreatePaymentTermData,
): Promise<PaymentTermResult> => {
  try {
    const { businessId } = await requireBusinessLedger();
    const { name, description, daysNet, discountDays, discountPercent } = paymentTermData;
    const paymentTerm = await prisma.paymentTerm.create({
      data: { name, description, daysNet, discountDays, discountPercent, businessId },
    });

    revalidatePath("/");
    return {
      data: paymentTerm,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Update payment term
export const updatePaymentTermAction = async (
  paymentTermData: UpdatePaymentTermData,
): Promise<PaymentTermResult> => {
  try {
    const { businessId } = await requireBusinessLedger();
    const { id, name, description, daysNet, discountDays, discountPercent, isActive } = paymentTermData;

    const paymentTerm = await prisma.paymentTerm.update({
      where: { id, businessId },
      data: { name, description, daysNet, discountDays, discountPercent, isActive },
    });

    revalidatePath("/");
    return {
      data: paymentTerm,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Get payment term by ID
export const getPaymentTermByIdAction = async (
  id: string,
): Promise<PaymentTermResult> => {
  try {
    const businessId = await getCurrentBusinessId();
    if (!businessId) throw new Error("No business selected");
    const paymentTerm = await prisma.paymentTerm.findUnique({
      where: { id, businessId },
    });

    return {
      data: paymentTerm,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Delete payment term
export const deletePaymentTermAction = async (
  id: string,
): Promise<PaymentTermResult> => {
  try {
    const { businessId } = await requireBusinessLedger();
    const paymentTerm = await prisma.$transaction(async (tx) => {
      await lockBusinessStock(tx, businessId);
      const where = { id, businessId };
      const term = await tx.paymentTerm.findUnique({
        where,
        select: { _count: { select: { parties: true, purchases: true, sales: true } } },
      });
      if (!term) throw new Error("Payment term not found");
      const { parties, purchases, sales } = term._count;
      if (parties + purchases + sales > 0) {
        return tx.paymentTerm.update({ where, data: { isActive: false } });
      }
      return tx.paymentTerm.delete({ where });
    });

    revalidatePath("/");
    return { data: paymentTerm, errorMessage: null };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};

// Toggle payment term status
export const togglePaymentTermStatusAction = async (
  id: string,
): Promise<PaymentTermResult> => {
  try {
    const { businessId } = await requireBusinessLedger();
    const paymentTerm = await prisma.$transaction(async (tx) => {
      await lockBusinessStock(tx, businessId);
      const where = { id, businessId };
      const currentTerm = await tx.paymentTerm.findUnique({ where, select: { isActive: true } });
      if (!currentTerm) throw new Error("Payment term not found");

      return tx.paymentTerm.update({ where, data: { isActive: !currentTerm.isActive } });
    });

    revalidatePath("/");
    return {
      data: paymentTerm,
      errorMessage: null,
    };
  } catch (error) {
    return {
      data: null,
      errorMessage: getErrorMessage(error),
    };
  }
};
