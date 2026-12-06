import { MinimalCartSelections } from '../domain/minimal-cart-selections';
import { MinimalCartConversation } from './minimal-cart-conversation';

/**
 * odd/tasks/audit-fixes.md T1 (S2/S3): the deterministic pick the server
 * makes when the model ran no cart tool, and the presentation question of
 * the product in focus.
 */
const SENDER = '5215550004444';
const INABA = 'a0000000-0000-4000-8000-000000000301';
const INABA_4 = 'b0000000-0000-4000-8000-000000301001';
const INABA_20 = 'b0000000-0000-4000-8000-000000301002';
const NAME = 'Inaba Churu Atún Premio Cremoso para Gato';
const OPTIONS =
  'Encontré estas opciones:\n• *Inaba Churu Atún Premio Cremoso para Gato:\n   ◦ 4 tubos $79.00\n   ◦ 20 tubos $349.00\n¿Cuál te gustaría llevar?';

function conversation(
  text: string,
  previousAssistantText: string | null = OPTIONS,
) {
  const selections = new MinimalCartSelections(SENDER);
  selections.register({ productId: INABA, productName: NAME });
  selections.register({
    productId: INABA,
    productName: NAME,
    variantId: INABA_4,
    variantName: `${NAME} 4 tubos`,
  });
  selections.register({
    productId: INABA,
    productName: NAME,
    variantId: INABA_20,
    variantName: `${NAME} 20 tubos`,
  });
  return new MinimalCartConversation(selections, text, null, {
    previousAssistantText,
    recentCustomerTexts: [],
  });
}

describe('MinimalCartConversation.deterministicPick (T1 S2)', () => {
  it.each([
    ['quiero el de 4 tubos', INABA_4, 1, true],
    ['quiero el de 20 tubos', INABA_20, 1, true],
    ['quiero 2 de 4 tubos', INABA_4, 2, false],
    ['el de 4 tubos', INABA_4, 1, true],
  ])('«%s» → %s × %d', (text, variantId, quantity, defaulted) => {
    const picked = conversation(text).deterministicPick();
    expect(picked).toMatchObject({
      kind: 'ready',
      intent: { productId: INABA, operation: 'add', quantity },
      selection: { productId: INABA, variantId },
      defaulted,
    });
  });

  it.each([
    ['a question', '¿quiero el de 4 tubos?'],
    ['a negation', 'no quiero el de 4 tubos'],
    ['a removal', 'quita el de 4 tubos'],
    ['a total', 'deja 2 de 4 tubos'],
    ['a price number', 'quiero el de 79 pesos'],
    ['a plural pick without a count', 'quiero los de 4 tubos'],
    ['no add request', 'tengo 2 gatos'],
  ])('%s is never picked («%s»)', (_label, text) => {
    expect(conversation(text).deterministicPick()).toBeNull();
  });

  it('nothing shown in the previous message → null', () => {
    expect(
      conversation(
        'quiero el de 4 tubos',
        'Hola, ¿en qué te ayudo?',
      ).deterministicPick(),
    ).toBeNull();
  });

  it('a stored cart line never fixes the presentation without a model call', () => {
    expect(
      conversation('agrega otro de otra presentación').deterministicPick([
        { productId: INABA, variantId: INABA_4 },
      ]),
    ).toBeNull();
  });

  it('a product without a presentation named asks which one', () => {
    expect(conversation('quiero uno').deterministicPick()).toEqual({
      kind: 'target_required',
      question:
        '¿Qué presentación desea agregar: 4 tubos o 20 tubos? No modifiqué el carrito.',
    });
  });
});

describe('MinimalCartConversation.focusedPresentationQuestion (T1 S3)', () => {
  it('the one product shown before', () => {
    expect(conversation('¿y ese?').focusedPresentationQuestion()).toBe(
      '¿Qué presentación desea agregar: 4 tubos o 20 tubos? No modifiqué el carrito.',
    );
  });

  it('nothing in focus → null', () => {
    expect(conversation('hola', null).focusedPresentationQuestion()).toBeNull();
  });
});
