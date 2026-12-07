import {
  appointmentReplyId,
  interactiveReplyText,
  parseAppointmentReplyId,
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

/**
 * S15a: the near-appointment buttons ([Cambiar horario] [Cancelar cita] and
 * [Sí, cancelarla] [No, mantenerla]) carry the appointment's request id, so
 * a tap on an old question never acts on another appointment.
 */
describe('appointment reply ids (S15a)', () => {
  it.each([
    ['change', 'appt_change:req-77'],
    ['cancel', 'appt_cancel:req-77'],
    ['cancel_yes', 'appt_cancel_yes:req-77'],
    ['cancel_no', 'appt_cancel_no:req-77'],
  ] as const)('%s builds %s and parses back', (action, id) => {
    expect(appointmentReplyId(action, 'req-77')).toBe(id);
    expect(parseAppointmentReplyId(id)).toEqual({
      action,
      requestId: 'req-77',
    });
  });

  it('parses a UUID request id', () => {
    const id = 'appt_cancel_yes:3f2b6c1e-8a4d-4c2b-9f1e-0a1b2c3d4e5f';
    expect(parseAppointmentReplyId(id)).toEqual({
      action: 'cancel_yes',
      requestId: '3f2b6c1e-8a4d-4c2b-9f1e-0a1b2c3d4e5f',
    });
  });

  it.each([
    'appt_change',
    'appt_change:',
    'appt_other:req-77',
    'appt_cancel:req 77',
    'appt_cancel:req-77:x',
    `appt_cancel:${'a'.repeat(65)}`,
    'slot_pick:2',
    '',
    undefined,
    7,
  ])('%p is not an appointment reply', (id) => {
    expect(parseAppointmentReplyId(id)).toBeNull();
  });

  it('the inbound text of a tap is the fixed button wording, whatever the title', () => {
    expect(interactiveReplyText('appt_change:req-77', 'x')).toBe(
      'Cambiar horario',
    );
    expect(interactiveReplyText('appt_cancel:req-77', 'x')).toBe(
      'Cancelar cita',
    );
    expect(interactiveReplyText('appt_cancel_yes:req-77', 'x')).toBe(
      'Sí, cancelarla',
    );
    expect(interactiveReplyText('appt_cancel_no:req-77', undefined)).toBe(
      'No, mantenerla',
    );
  });

  it('is not a cart/checkout intent nor a slot pick', () => {
    expect(parseInteractiveReplyId('appt_cancel:req-77')).toBeNull();
    expect(parseSlotPickReplyId('appt_cancel:req-77')).toBeNull();
  });
});
