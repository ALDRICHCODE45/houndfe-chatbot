/**
 * The customer states of the paraphrase corpus. Dates are relative to the
 * moment the world is built, so the live eval and the CI spec read the same
 * shapes on any day: a backorder arrives in 3 days, the appointment is
 * tomorrow (never inside the 3 h «near» window).
 */
import type { BackorderBot } from '../../../src/backorders/domain/backorder';
import type { OrderHistoryResponse } from '../../../src/chatbot-api/domain/dtos/sales.dto';
import type { SchedulingAppointment } from '../../../src/conversation/domain/scheduling-state';
import type { OpenRestockRequest } from '../../../src/llm-agent/domain/customer-state';
import type { NlStateName } from './types';

const DAY = 24 * 60 * 60_000;

/** Catalog product 4 (out of stock in the fixture): what was set aside. */
export const BO_PRODUCT_ID = 'a0000000-0000-4000-8000-000000000004';
export const BO_PRODUCT_NAME = 'Croquetas Dog Chow Cachorro Raza Pequeña 4 kg';
export const BO_PRICE_CENTS = 38900;
export const BO_ID_1 = '8c1d0000-1111-4222-8333-444455556661';
export const BO_ID_2 = '8c1d0000-1111-4222-8333-444455556662';
export const SALE_ID = 'e0000000-0000-4000-8000-000000000042';
export const SALE_FOLIO = 'V-000042';
export const HISTORY_SALE_ID = 'e0000000-0000-4000-8000-000000000043';
export const CHECKOUT_KEY = '77777777-7777-4777-8777-777777777777';
export const APPOINTMENT_REQUEST_ID = 'req-nl-1';
export const OFFER_DECISION_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
/** Catalog product 2 variant 1 (Pro Plan 3 kg, in stock): the cart line. */
export const CART_PRODUCT_ID = 'a0000000-0000-4000-8000-000000000002';
export const CART_VARIANT_ID = 'b0000000-0000-4000-8000-000000000201';
export const CART_PRICE_CENTS = 64900;

export function backorder(
  now: number,
  overrides: Partial<BackorderBot> = {},
): BackorderBot {
  return {
    id: BO_ID_1,
    folio: 'BO-000002',
    status: 'WAITING',
    productId: BO_PRODUCT_ID,
    productName: BO_PRODUCT_NAME,
    variantId: null,
    variantName: null,
    quantity: 3,
    referencePriceCents: BO_PRICE_CENTS,
    currentPriceCents: null,
    finalPriceCents: null,
    scheduledAt: new Date(now - 2 * DAY).toISOString(),
    estimatedAt: new Date(now + 3 * DAY).toISOString(),
    estimatedArrivalDays: 5,
    reservedAt: null,
    reservedUntil: null,
    reminderAt: null,
    queuePosition: 1,
    saleId: null,
    cancelledByKind: null,
    cancelReason: null,
    branchName: 'Centro',
    customerFirstName: 'Mariana',
    ...overrides,
  };
}

export function reservedBackorder(now: number): BackorderBot {
  return backorder(now, {
    status: 'RESERVED',
    estimatedAt: new Date(now - DAY / 2).toISOString(),
    reservedAt: new Date(now - DAY / 4).toISOString(),
    reservedUntil: new Date(now + DAY).toISOString(),
    reminderAt: new Date(now + DAY / 2).toISOString(),
    currentPriceCents: BO_PRICE_CENTS,
    finalPriceCents: BO_PRICE_CENTS,
    queuePosition: null,
  });
}

/** A placed order the backend history reports (latest first). */
export function historyOrder(
  now: number,
  over: Partial<OrderHistoryResponse> = {},
): OrderHistoryResponse {
  return {
    saleId: HISTORY_SALE_ID,
    folio: 'V-000043',
    confirmedAt: new Date(now - 2 * DAY).toISOString(),
    channel: 'ONLINE',
    deliveryStatus: 'SHIPPED',
    paymentStatus: 'PAID',
    totalCents: 52900,
    paidCents: 52900,
    debtCents: 0,
    items: [
      {
        productId: 'a0000000-0000-4000-8000-000000000003',
        variantId: 'b0000000-0000-4000-8000-000000000301',
        productName: 'Croquetas Royal Canin Mini Adult para Perro',
        variantName: '2 kg',
        quantity: 1,
        unitPriceCents: 52900,
      },
    ],
    payments: [{ method: 'TRANSFER', amountCents: 52900, reference: null }],
    shippingAddress: { street: 'Av. Coyoacán', zipCode: '03100' },
    paymentState: 'PAID',
    ...over,
  };
}

export const PICKUP_LOCATION = {
  name: 'Sucursal Centro',
  address: {
    addressLine1: 'Av. Insurgentes Sur 1000',
    addressLine2: null,
    neighborhood: 'Del Valle',
    municipality: 'Benito Juárez',
    state: 'Ciudad de México',
    postalCode: '03100',
    formatted:
      'Av. Insurgentes Sur 1000, Del Valle, Benito Juárez, Ciudad de México, 03100',
  },
  hours: {
    timeZone: 'America/Mexico_City',
    days: [],
    summary: 'Lunes a sábado: 09:00–19:00. Domingo: 10:00–14:00.',
  },
};

/** The placed order the minimal route keeps in the conversation. */
export interface NlPlacedSale {
  saleId: string;
  folio: string | null;
  totalCents: number;
  paid?: true;
  pickup?: {
    checkoutKey: string;
    location: typeof PICKUP_LOCATION | null;
  };
}

/** Everything a state may hold; `buildNlWorld` turns it into stores. */
export interface NlStateFixture {
  backorders: BackorderBot[];
  /** The backorder offer armed after a RESTOCK estimate. */
  offer: boolean;
  placed: NlPlacedSale | null;
  receiptInReview: boolean;
  /** Extra backend-history orders, before the fake's own old orders. */
  history: OrderHistoryResponse[];
  appointment: SchedulingAppointment | null;
  cart: boolean;
  restockRequests: OpenRestockRequest[];
}

const EMPTY: NlStateFixture = {
  backorders: [],
  offer: false,
  placed: null,
  receiptInReview: false,
  history: [],
  appointment: null,
  cart: false,
  restockRequests: [],
};

const unpaidHistory = (now: number, pickup: boolean) =>
  historyOrder(now, {
    saleId: SALE_ID,
    folio: SALE_FOLIO,
    confirmedAt: new Date(now - 60 * 60_000).toISOString(),
    deliveryStatus: pickup ? 'NOT_APPLICABLE' : 'PENDING',
    paymentStatus: 'CREDIT',
    totalCents: 64900,
    paidCents: 0,
    debtCents: 64900,
    payments: [],
    paymentState: 'PENDING',
  });

export function stateFixture(name: NlStateName, now: number): NlStateFixture {
  const placed = (over: Partial<NlPlacedSale> = {}): NlPlacedSale => ({
    saleId: SALE_ID,
    folio: SALE_FOLIO,
    totalCents: 64900,
    ...over,
  });
  switch (name) {
    case 'none':
      return EMPTY;
    case 'bo_waiting':
      return { ...EMPTY, backorders: [backorder(now)] };
    case 'bo_two':
      return {
        ...EMPTY,
        backorders: [
          backorder(now),
          backorder(now, {
            id: BO_ID_2,
            folio: 'BO-000003',
            quantity: 1,
            productId: 'a0000000-0000-4000-8000-000000000007',
            productName:
              "Croquetas Hill's Science Diet Gato Adulto Esterilizado",
            variantId: 'b0000000-0000-4000-8000-000000000702',
            variantName: '3.2 kg',
            referencePriceCents: 98900,
          }),
        ],
      };
    case 'bo_reserved':
      return { ...EMPTY, backorders: [reservedBackorder(now)] };
    case 'bo_offer':
      return { ...EMPTY, offer: true };
    case 'bo_and_order':
      return {
        ...EMPTY,
        backorders: [backorder(now)],
        history: [historyOrder(now)],
      };
    case 'order_unpaid_delivery':
      return {
        ...EMPTY,
        placed: placed(),
        history: [unpaidHistory(now, false)],
      };
    case 'order_unpaid_pickup':
      return {
        ...EMPTY,
        placed: placed({
          pickup: { checkoutKey: CHECKOUT_KEY, location: PICKUP_LOCATION },
        }),
        history: [unpaidHistory(now, true)],
      };
    case 'order_in_review':
      return {
        ...EMPTY,
        placed: placed(),
        receiptInReview: true,
        history: [
          { ...unpaidHistory(now, false), paymentState: 'RECEIPT_PENDING' },
        ],
      };
    case 'order_paid':
      return {
        ...EMPTY,
        placed: placed({ paid: true }),
        history: [
          historyOrder(now, {
            saleId: SALE_ID,
            folio: SALE_FOLIO,
            deliveryStatus: 'PENDING',
            totalCents: 64900,
            paidCents: 64900,
          }),
        ],
      };
    case 'order_shipped_history':
      return { ...EMPTY, history: [historyOrder(now)] };
    case 'appointment':
      return {
        ...EMPTY,
        appointment: {
          requestId: APPOINTMENT_REQUEST_ID,
          subtype: 'TALK_TO_HUMAN',
          // Tomorrow at the same time: far from the near window.
          scheduledFor: new Date(now + 26 * 60 * 60_000).toISOString(),
          scheduleVersion: 1,
          timeZone: 'America/Mexico_City',
          rescheduleCount: 0,
        },
      };
    case 'cart':
      return { ...EMPTY, cart: true };
    case 'cart_and_backorder':
      return { ...EMPTY, cart: true, backorders: [backorder(now)] };
    case 'restock_open':
      return {
        ...EMPTY,
        restockRequests: [
          { productName: BO_PRODUCT_NAME, requestedQuantity: 2 },
        ],
      };
  }
}
