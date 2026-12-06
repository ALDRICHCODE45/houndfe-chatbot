import {
  interactiveReplyText,
  parseInteractiveReplyId,
  parseSlotPickReplyId,
  slotPickReplyId,
} from './customer-reply';

/**
 * S9a: a tapped scheduling list row (`slot_pick:<n>`) reads as the typed
 * number, so the scheduling policy books it exactly like «2».
 */
describe('slot_pick reply ids (S9a)', () => {
  it('builds slot_pick:<n> for the 1-based offer index', () => {
    expect(slotPickReplyId(1)).toBe('slot_pick:1');
    expect(slotPickReplyId(10)).toBe('slot_pick:10');
  });

  it.each([
    ['slot_pick:1', 1],
    ['slot_pick:2', 2],
    ['slot_pick:10', 10],
  ])('%s is the offer index %d', (id, index) => {
    expect(parseSlotPickReplyId(id)).toBe(index);
  });

  it.each([
    'slot_pick',
    'slot_pick:',
    'slot_pick:0',
    'slot_pick:11',
    'slot_pick:01',
    'slot_pick:2a',
    'slot_pick:-1',
    'slot_pick:2:3',
    'opt-1',
    'pick_product:abc',
    '',
    undefined,
    7,
  ])('%p is not a slot pick', (id) => {
    expect(parseSlotPickReplyId(id)).toBeNull();
  });

  it('the inbound text of a tap is the number, whatever the row title', () => {
    expect(interactiveReplyText('slot_pick:2', 'Mañana')).toBe('2');
    expect(interactiveReplyText('slot_pick:10', undefined)).toBe('10');
  });

  it('a malformed slot id keeps the title fallback (never a number)', () => {
    expect(interactiveReplyText('slot_pick:0', 'Mañana')).toBe('Mañana');
  });

  it('is not a cart/checkout intent: the agent tap router sees null', () => {
    expect(parseInteractiveReplyId('slot_pick:2')).toBeNull();
  });
});
