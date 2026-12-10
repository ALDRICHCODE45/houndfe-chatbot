/**
 * natural-language T17 (S20): the order history the local backend returned
 * for the simulator's seeded customer (GET /chatbot-api/customers/by-phone/
 * :phone/orders, houndfe-backend 23b633d2, 2026-12-10), anonymized: ids
 * replaced, address and payment reference made up. The real shape as the
 * backend sends it (latest first, at most 5, `fulfillmentMode`, `pet`,
 * `paymentDueAt`, `paymentState`), parsed by the bot's real parser in the
 * specs. A-202612-000047 has a receipt in review, A-202612-000046 and
 * A-202612-000043 are unpaid PICKUP orders, A-202612-000045/44 are paid.
 */
export const ORDER_HISTORY_SIM_RAW: unknown = [
  {
    saleId: 'f0000000-0000-4000-8000-000000000001',
    folio: 'A-202612-000047',
    confirmedAt: '2026-12-10T02:36:24.204Z',
    channel: 'ONLINE',
    deliveryStatus: 'PENDING',
    fulfillmentMode: 'PICKUP',
    paymentStatus: 'CREDIT',
    totalCents: 45900,
    paidCents: 0,
    debtCents: 45900,
    items: [
      {
        productId: 'f1000000-0000-4000-8000-000000000002',
        variantId: null,
        productName: 'Croquetas Adulto Pollo 4 kg (sim)',
        variantName: null,
        quantity: 1,
        unitPriceCents: 45900,
        pet: null,
      },
    ],
    payments: [],
    shippingAddress: null,
    paymentDueAt: '2026-12-12T02:36:24.204Z',
    paymentState: 'RECEIPT_PENDING',
  },
  {
    saleId: 'f0000000-0000-4000-8000-000000000003',
    folio: 'A-202612-000046',
    confirmedAt: '2026-12-10T02:30:57.181Z',
    channel: 'ONLINE',
    deliveryStatus: 'PENDING',
    fulfillmentMode: 'PICKUP',
    paymentStatus: 'CREDIT',
    totalCents: 45900,
    paidCents: 0,
    debtCents: 45900,
    items: [
      {
        productId: 'f1000000-0000-4000-8000-000000000002',
        variantId: null,
        productName: 'Croquetas Adulto Pollo 4 kg (sim)',
        variantName: null,
        quantity: 1,
        unitPriceCents: 45900,
        pet: null,
      },
    ],
    payments: [],
    shippingAddress: null,
    paymentDueAt: '2026-12-12T02:30:57.181Z',
    paymentState: 'PENDING',
  },
  {
    saleId: 'f0000000-0000-4000-8000-000000000004',
    folio: 'A-202612-000045',
    confirmedAt: '2026-12-10T02:26:39.559Z',
    channel: 'ONLINE',
    deliveryStatus: 'PENDING',
    fulfillmentMode: 'PICKUP',
    paymentStatus: 'PAID',
    totalCents: 45900,
    paidCents: 45900,
    debtCents: 0,
    items: [
      {
        productId: 'f1000000-0000-4000-8000-000000000002',
        variantId: null,
        productName: 'Croquetas Adulto Pollo 4 kg (sim)',
        variantName: null,
        quantity: 1,
        unitPriceCents: 45900,
        pet: null,
      },
    ],
    payments: [
      {
        method: 'TRANSFER',
        amountCents: 45900,
        reference: 'TRF-0001',
      },
    ],
    shippingAddress: null,
    paymentDueAt: '2026-12-12T02:26:39.559Z',
    paymentState: 'PAID',
  },
  {
    saleId: 'f0000000-0000-4000-8000-000000000005',
    folio: 'A-202612-000044',
    confirmedAt: '2026-12-10T02:23:18.620Z',
    channel: 'ONLINE',
    deliveryStatus: 'PENDING',
    fulfillmentMode: 'DELIVERY',
    paymentStatus: 'PAID',
    totalCents: 45900,
    paidCents: 45900,
    debtCents: 0,
    items: [
      {
        productId: 'f1000000-0000-4000-8000-000000000002',
        variantId: null,
        productName: 'Croquetas Adulto Pollo 4 kg (sim)',
        variantName: null,
        quantity: 1,
        unitPriceCents: 45900,
        pet: null,
      },
    ],
    payments: [
      {
        method: 'CASH',
        amountCents: 45900,
        reference: null,
      },
    ],
    shippingAddress: {
      street: 'Calle Ejemplo',
      zipCode: '03100',
    },
    paymentDueAt: '2026-12-12T02:23:18.620Z',
    paymentState: 'PAID',
  },
  {
    saleId: 'f0000000-0000-4000-8000-000000000006',
    folio: 'A-202612-000043',
    confirmedAt: '2026-12-10T02:23:18.502Z',
    channel: 'ONLINE',
    deliveryStatus: 'PENDING',
    fulfillmentMode: 'PICKUP',
    paymentStatus: 'CREDIT',
    totalCents: 45900,
    paidCents: 0,
    debtCents: 45900,
    items: [
      {
        productId: 'f1000000-0000-4000-8000-000000000002',
        variantId: null,
        productName: 'Croquetas Adulto Pollo 4 kg (sim)',
        variantName: null,
        quantity: 1,
        unitPriceCents: 45900,
        pet: null,
      },
    ],
    payments: [],
    shippingAddress: null,
    paymentDueAt: null,
    paymentState: 'PENDING',
  },
];

/** The same body from a backend without `fulfillmentMode` (today's prod). */
export function orderHistorySimRawWithoutMode(): unknown {
  return (ORDER_HISTORY_SIM_RAW as Record<string, unknown>[]).map((order) => {
    const { fulfillmentMode: _mode, ...rest } = order;
    void _mode;
    return rest;
  });
}
