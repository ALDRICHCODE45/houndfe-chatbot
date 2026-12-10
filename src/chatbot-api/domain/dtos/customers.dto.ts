import type { CustomerPet } from './customer-pets.dto';

export interface CustomerDeliveryAddressResponse {
  id: string;
  label: string | null;
  street: string;
  exteriorNumber: string | null;
  interiorNumber: string | null;
  zipCode: string | null;
  neighborhood: string | null;
  municipality: string | null;
  city: string | null;
  state: string | null;
  visualReferences: string | null;
  carrierPhone: string | null;
}

export interface CustomerProfileResponse {
  customerId: string;
  firstName: string;
  lastName: string | null;
  phoneCountryCode: string | null;
  phone: string | null;
  preferredPaymentMethod: string | null;
  address: CustomerDeliveryAddressResponse | null;
  /** ACTIVE pets, sorted by name (customer-pets contract §2). Only in the
   *  by-phone lookup, and only when the credential has `pets:read`: absent
   *  (not `[]`) otherwise. */
  pets?: CustomerPet[];
  /** natural-language T19i (backend sale-cancel contract T4 §8.1): the
   *  customer's store credit balance (integer cents ≥ 0, never expires).
   *  Only in the by-phone lookup; absent from older backends and when
   *  malformed (unknown, never `0`). */
  storeCreditBalanceCents?: number;
}

export interface CustomerLookupResponse {
  found: boolean;
  customer: CustomerProfileResponse | null;
}

export interface CustomerUpsertInput {
  firstName: string;
  lastName?: string;
  phoneCountryCode: string;
  phone: string;
  preferredPaymentMethod?: string;
  address: {
    label?: string;
    street: string;
    exteriorNumber?: string;
    interiorNumber?: string;
    zipCode?: string;
    neighborhood?: string;
    municipality?: string;
    city?: string;
    state?: string;
    visualReferences?: string;
    carrierPhone?: string;
  };
}

export interface CustomerUpsertResponse {
  status: 'created' | 'updated';
  customer: CustomerProfileResponse;
}

/**
 * T19i: the store credit balance of a by-phone lookup — the cents (≥ 0) of a
 * found customer, `0` for a customer that does not exist (nothing to use),
 * `null` when unknown (older backend, malformed value).
 */
export function storeCreditBalanceOf(
  lookup: CustomerLookupResponse | null | undefined,
): number | null {
  if (lookup === null || lookup === undefined) return null;
  if (!lookup.found || lookup.customer === null) return 0;
  const value = lookup.customer.storeCreditBalanceCents;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}
