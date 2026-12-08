import {
  isBackorderConfirmText,
  isBackorderConfirmWish,
} from './backorder-confirm';

describe('isBackorderConfirmWish (natural-language T6, S7)', () => {
  // Live eval 2026-12-08: with a RESERVED backorder these got the status
  // reply (or reached the model) instead of the confirmation.
  it.each([
    'Hola, vi que ya llegó mi apartado, sí lo quiero',
    'oiga ya llegó lo mío no? lo quiero confirmar',
    'Qué bueno que ya llegó! sí lo quiero, ¿cómo le hago para pagarlo?',
    'ya llegaron mis croquetas? las quiero, confírmenlas',
    'quiero confirmar mi apartado',
    'confirmo lo que aparté',
    'buenas, ya vi que llegó lo mío, me lo quedo',
  ])('%j confirms the reserved backorder', (text) => {
    expect(isBackorderConfirmWish(text)).toBe(true);
  });

  it.each([
    // A wish with nothing that points at the backorder.
    '¿tienen Kong grande? lo quiero',
    'sí lo quiero',
    // Negated / status only / cancel.
    'ya llegó mi apartado? todavía no lo quiero confirmar',
    'no lo quiero, ya llegó tarde',
    'ya llegó mi apartado?',
    'no, no lo cancelen',
    'no lo cancelo, todavía lo quiero',
    'mi esposa dice que ya no lo quiere pero yo sí, déjalo así',
    '¿si cancelo lo que aparté me cobran algo?',
  ])('%j is not a confirmation wish', (text) => {
    expect(isBackorderConfirmWish(text)).toBe(false);
  });

  it('existing behavior: the bare whole-message confirmations are unchanged', () => {
    for (const text of ['sí', 'sí lo quiero', 'lo confirmo', 'confirmo'])
      expect(isBackorderConfirmText(text)).toBe(true);
    expect(isBackorderConfirmText('ya llegó mi apartado, sí lo quiero')).toBe(
      false,
    );
  });
});
