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

/**
 * odd/tasks/audit-fixes.md T14/T15 follow-up: «<Nombre> es grande» only
 * yields `knownSizes` (sizes of pets already known); on its own it is not a
 * pet statement that turns a cart request into a misplaced call.
 */
describe('MinimalCartConversation.isPetStatementOnly — size-only sentences', () => {
  const GRANDE = 'a0000000-0000-4000-8000-000000000701';
  const CHICA = 'a0000000-0000-4000-8000-000000000702';
  const GRANDE_NAME =
    '[PRUEBA] Croquetas Naturales Sin Grano para Perros Adultos de Raza Grande 18 kg';
  const CHICA_NAME =
    '[PRUEBA] Croquetas Naturales Sin Grano para Perros Adultos de Raza Chica 18 kg';
  const SIZE_OPTIONS = `Encontré estas opciones:\n• *${CHICA_NAME}*: $199.00\n• *${GRANDE_NAME}*: $1,599.00\n¿Cuál te gustaría llevar?`;
  const sized = (text: string) => {
    const selections = new MinimalCartSelections(SENDER);
    selections.register({ productId: CHICA, productName: CHICA_NAME });
    selections.register({ productId: GRANDE, productName: GRANDE_NAME });
    return new MinimalCartConversation(selections, text, null, {
      previousAssistantText: SIZE_OPTIONS,
      recentCustomerTexts: [],
    });
  };

  it('«Agrégame las de raza grande, Max es grande» with options pending is a cart request', () => {
    const turn = sized('Agrégame las de raza grande, Max es grande');
    expect(turn.isPetStatementOnly()).toBe(false);
    expect(turn.hasCartRequest()).toBe(true);
  });

  it('a size-only sentence is not a pet statement («Max es grande», «Max es grande y Luna es chiquita»)', () => {
    expect(sized('Max es grande').isPetStatementOnly()).toBe(false);
    expect(sized('Max es grande y Luna es chiquita').isPetStatementOnly()).toBe(
      false,
    );
  });

  it('«Max es grande» alone still asks for no cart change', () => {
    expect(sized('Max es grande').hasCartRequest()).toBe(false);
    expect(sized('Max es grande y Luna es chiquita').hasCartRequest()).toBe(
      false,
    );
  });

  it('a new pet (main or listed) still counts as a pet statement', () => {
    expect(sized('tengo dos perritos, Max y Luna').isPetStatementOnly()).toBe(
      true,
    );
    expect(
      sized('mi perrita Luna es una labrador de 3 años').isPetStatementOnly(),
    ).toBe(true);
  });
});
