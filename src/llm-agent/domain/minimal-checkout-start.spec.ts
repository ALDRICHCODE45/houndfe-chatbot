import {
  INTERACTIVE_FULFIL_DELIVERY_TEXT,
  INTERACTIVE_FULFIL_PICKUP_TEXT,
  fulfilmentChoiceButtons,
  interactiveReplyText,
  parseInteractiveReplyId,
} from './customer-reply';
import {
  isCartOrderWish,
  isCheckoutStartRequest,
} from './minimal-checkout-start';

describe('isCheckoutStartRequest (retest S4, N15)', () => {
  it.each([
    'quiero comprar',
    'Quiero comprar.',
    'quiero comprar 🙌',
    'Quiero comprar',
    'Seguir con la compra',
    'sí, quiero comprar por favor',
    'ok quiero comprarlo',
    'lo quiero comprar',
    'quiero hacer mi pedido',
    'continuar con la compra',
    // S21: the new button wording, typed.
    'Terminar mi compra',
    'terminar la compra',
    'terminamos',
    'Terminamos.',
    'ok, terminamos',
    'sí, terminamos por favor',
    'quiero terminar mi compra',
    'terminamos la compra',
    'terminamos mi compra',
  ])('«%s» starts checkout', (text) => {
    expect(isCheckoutStartRequest(text)).toBe(true);
  });

  it.each([
    'quiero comprar para recoger en tienda',
    'envíamelo a mi casa',
    'quiero comprar croquetas nupec',
    'quiero comprar, envío a domicilio',
    '¿puedo comprar en tienda?',
    'Envío a domicilio',
    'Recoger en tienda',
    'quiero pagar',
    'sí',
    // S21: «terminamos» inside a sentence that is not about buying.
    'no terminamos',
    'terminamos mañana',
    'terminamos de comer',
    'ya terminamos el bulto de croquetas',
    'cuando terminamos el tratamiento',
    '¿a qué hora terminamos?',
    'terminamos con el perro en el veterinario',
  ])('«%s» is not a bare checkout start', (text) => {
    expect(isCheckoutStartRequest(text)).toBe(false);
  });

  // natural-language T6 (S7): natural closings the live eval sent to the
  // model (which answered «no tiene pedidos» from getMyOrders).
  it.each([
    'Ya, cóbrame',
    'va, me lo llevo',
    'dale, hagamos el pedido',
    'Listo, eso es todo, ¿cómo le hago para pagar?',
    'ok ya quedó, ¿cómo pago?',
    'Ya es todo, ¿me lo pueden enviar?',
    'ya me decidí, lo compro',
    'cóbrame porfa',
    'eso sería todo, ¿cómo te pago?',
  ])('T6: «%s» starts checkout', (text) => {
    expect(isCheckoutStartRequest(text)).toBe(true);
  });

  it.each([
    'todavía no quiero pagar, quiero ver más cosas',
    'no quiero pagar todavía',
    '¿cómo pago?',
    'eso es todo, gracias',
    '¿Me guardas el carrito para mañana?',
    'no me cobres todavía',
    '¿cuánto me cobras de envío?',
    'me lo llevo mañana a la tienda',
  ])('T6: «%s» is still not a checkout start', (text) => {
    expect(isCheckoutStartRequest(text)).toBe(false);
  });

  it('T6: «me lo llevo» / «lo compro» right after a product offer is the add, not the checkout', () => {
    expect(
      isCheckoutStartRequest('va, me lo llevo', { productOffered: true }),
    ).toBe(false);
    expect(isCheckoutStartRequest('lo compro', { productOffered: true })).toBe(
      false,
    );
    // The unambiguous closings still start it.
    expect(
      isCheckoutStartRequest('Ya, cóbrame', { productOffered: true }),
    ).toBe(true);
  });
});

describe('delivery-or-pickup buttons', () => {
  it('are bound to the cart reference and parse back to their mode', () => {
    const interactive = fulfilmentChoiceButtons('ref1', 'prompt');
    expect(interactive).toEqual({
      type: 'buttons',
      buttons: [
        { id: 'fulfil_delivery:ref1', title: 'Envío a domicilio' },
        { id: 'fulfil_pickup:ref1', title: 'Recoger en tienda' },
      ],
      prompt: 'prompt',
    });
    expect(parseInteractiveReplyId('fulfil_delivery:ref1')).toEqual({
      kind: 'fulfilment',
      mode: 'delivery',
      reference: 'ref1',
    });
    expect(parseInteractiveReplyId('fulfil_pickup:ref1')).toEqual({
      kind: 'fulfilment',
      mode: 'pickup',
      reference: 'ref1',
    });
    expect(interactiveReplyText('fulfil_pickup:ref1', 'x')).toBe(
      INTERACTIVE_FULFIL_PICKUP_TEXT,
    );
    expect(interactiveReplyText('fulfil_delivery:ref1', 'x')).toBe(
      INTERACTIVE_FULFIL_DELIVERY_TEXT,
    );
  });

  it('a bare id without the cart reference is not honoured', () => {
    expect(parseInteractiveReplyId('fulfil_pickup')).toBeNull();
    expect(parseInteractiveReplyId('fulfil_delivery:')).toBeNull();
  });
});

/**
 * natural-language T9 (S10c): «mi pedido» said about the cart (live eval
 * rerun 2026-12-08: getMyOrders answered «no tiene pedidos»). The agent
 * uses it only with cart lines and nothing placed or set aside.
 */
describe('isCartOrderWish (T9, S10c)', () => {
  it.each([
    'Quiero finalizar mi pedido',
    '¿Cómo hago para que me lo manden?',
    'quiero terminar mi compra',
    'ya quiero mi pedido',
    'quiero terminar mi pedido',
    '¿cómo le hago para que me lo envíen?',
    'Ya quiero cerrar mi pedido porfa',
    'completar mi pedido',
  ])('%j is the cart order', (text) => {
    expect(isCartOrderWish(text)).toBe(true);
  });

  it.each([
    '¿Cómo va mi pedido?',
    '¿ya quedó mi pedido?',
    '¿para cuándo llega mi pedido?',
    'quiero cancelar mi pedido',
    '¿Cómo hago para que me lo manden a otra dirección?',
    'no quiero terminar mi compra todavía',
  ])('%j is not the cart order', (text) => {
    expect(isCartOrderWish(text)).toBe(false);
  });
});
