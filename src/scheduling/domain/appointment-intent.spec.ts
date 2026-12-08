import {
  isChangeConfirmation,
  isLooseAppointmentQuestion,
  parseAppointmentIntent,
  parseCancelAnswer,
  parseNearAppointmentReply,
} from './appointment-intent';

describe('parseAppointmentIntent (unit 14 T4: conservative, anchored)', () => {
  describe('what time is my appointment', () => {
    it.each([
      '¿a qué hora quedé?',
      'A que hora quede',
      'a qué hora quedamos?',
      '¿Cuándo es mi cita?',
      'cuando es mi cita',
      '¿a qué hora es mi cita?',
      'a que hora es la cita',
      'Hola, ¿a qué hora es mi cita?',
      'oye a qué hora quedé por favor',
      '¿qué día y a qué hora es mi cita?',
      '¿a qué hora me escriben?',
      'A QUÉ HORA QUEDÉ',
      '  a que hora quede   ',
      // S12a (1): natural phrasings, incl. the live N4 message.
      'Hola buenas tardes, a que hora teníamos agendada la atención con un humano?',
      '¿a qué hora me agendaron?',
      '¿a qué hora quedó agendada mi cita?',
      '¿cuándo es mi atención con una persona?',
      '¿cuándo me van a contactar?',
      '¿a qué hora tenía la cita?',
      'a qué hora tenemos la cita con el asesor',
      '¿a qué hora me van a contactar?',
      '¿qué día me agendaron?',
      'cuando me contactan',
    ])('%s', (text) => {
      expect(parseAppointmentIntent(text)).toBe('what_time');
    });
  });

  describe('change the appointment', () => {
    it.each([
      'quiero cambiar mi cita',
      'Quisiera cambiar mi cita, por favor',
      'necesito mover mi cita',
      'quiero reagendar mi cita',
      'quiero reprogramar la cita',
      '¿la puedo mover?',
      '¿puedo cambiar mi cita?',
      '¿se puede cambiar la cita?',
      '¿puedo cambiarla?',
      'cambiar mi cita',
      'reagendar',
      'quiero cambiar la hora de mi cita',
      'quiero cambiar mi cita para otro día',
      'me gustaría cambiar mi cita',
      'hola, quiero cambiar mi cita',
    ])('%s', (text) => {
      expect(parseAppointmentIntent(text)).toBe('change');
    });
  });

  describe('cancel the appointment', () => {
    it.each([
      'cancela mi cita',
      'Cancela mi cita por favor',
      'quiero cancelar mi cita',
      'cancelar la cita',
      'favor de cancelar mi cita',
      'ya no voy a poder ir a la cita',
      'Ya no voy a poder ir a mi cita',
      'ya no podré asistir a la cita',
      'ya no puedo ir a la cita',
      'no voy a poder asistir a mi cita',
      'ya no quiero la cita',
      'ya no necesito mi cita',
      'hola, ya no voy a poder ir a la cita',
    ])('%s', (text) => {
      expect(parseAppointmentIntent(text)).toBe('cancel');
    });
  });

  describe('everything else goes to the agent', () => {
    it.each([
      '',
      '   ',
      'hola',
      '1',
      'sí',
      'cancelar mi pedido',
      'cancela mi pedido',
      'quiero cambiar mi pedido',
      'quiero cambiar de producto',
      'cancela',
      'cancelar',
      'ya no quiero el producto',
      'ya no tengo dinero',
      '¿a qué hora abren?',
      '¿a qué hora cierran?',
      '¿cuándo llega mi pedido?',
      '¿a qué hora es la entrega?',
      'no entiendo mi cita',
      'tengo una cita con el doctor a las 5, ¿tienen croquetas?',
      'quiero cambiar mi cita pero primero dime si tienen croquetas',
      'mi cita es mañana, no cancela nada',
      'si no es mucha molestia, ¿a qué hora quedé?, y de paso quiero comprar croquetas para mi perro',
      'cuándo es la cita del perro con el veterinario',
      'cambiar',
      'mover',
      'quiero cancelar',
      // F4: generic phrasings that do not mention the appointment (a pickup,
      // an order or a delivery may be what the customer cannot attend).
      'ya no voy a poder',
      'Ya no voy a poder ir',
      'ya no puedo ir',
      'ya no puedo ir a recoger mi pedido',
      'ya no podré',
      'ya no podré asistir',
      'ya no podemos ir',
      'ya no voy a ir',
      'no voy a poder ir',
      'no voy a poder asistir',
      'hola, ya no voy a poder',
      'ya no voy a poder pasar por mi pedido',
      // S12a: the broadened phrasings never swallow store hours / service.
      '¿a qué hora es la atención?',
      '¿a qué hora es la atención en tienda?',
      '¿cuándo me envían mi pedido?',
      '¿cuándo me llega?',
    ])('%j', (text) => {
      expect(parseAppointmentIntent(text)).toBeNull();
    });

    it('a very long message is never an intent', () => {
      expect(
        parseAppointmentIntent(`quiero cambiar mi cita ${'x'.repeat(200)}`),
      ).toBeNull();
    });
  });
});

/**
 * natural-language T1 S4(d): «¿a qué hora me atienden?» is about store hours
 * unless the message refers to the appointment (cita / llamada / me van a
 * llamar…): only then is it the appointment time.
 */
describe('S4d: «me atienden» is the appointment only when it names it', () => {
  it.each([
    '¿a qué hora me atienden en mi cita?',
    'a que hora me van a atender para mi cita',
    'Hola, ¿a qué hora me atienden por la llamada?',
    '¿a qué hora me van a llamar?',
    'a que hora me llaman',
    '¿a qué hora es mi llamada?',
    'cuando me van a llamar',
    'a que hora es la llamada con el asesor',
    'buenas tardes, a qué hora me atienden para la cita?',
  ])('%s is the appointment time', (text) => {
    expect(parseAppointmentIntent(text)).toBe('what_time');
  });

  it.each([
    '¿a qué hora me atienden?',
    'a que hora me atienden',
    'Hola, ¿a qué hora me atienden?',
    '¿a que ora me atienden?',
    '¿cuándo me atienden?',
    '¿a qué hora me van a atender?',
    'buenas tardes, a qué hora me atienden por favor',
    '¿a qué hora abren?',
    'oiga, ¿a qué hora atienden?',
    'a q hora me atienden',
  ])('%j is not the appointment time', (text) => {
    expect(parseAppointmentIntent(text)).toBeNull();
  });
});

describe('isLooseAppointmentQuestion (S12a (2): only asked with an upcoming appointment)', () => {
  it.each([
    'Hola buenas tardes, a que hora teníamos agendada la atención con un humano?',
    '¿y entonces a qué hora me escribe el asesor?',
    'oiga cuándo es que me contactan, ya se me olvidó',
    '¿qué día quedamos para lo de la persona?',
    'perdón, ¿a qué hora era lo que agendé?',
    '¿cuándo me iba a escribir alguien del equipo?',
    'a que hora seria lo de la cita entonces',
  ])('%s', (text) => {
    expect(isLooseAppointmentQuestion(text)).toBe(true);
  });

  it.each([
    '',
    'hola',
    // no question word
    'no entiendo mi cita',
    'quiero hablar con una persona',
    // the listed negatives (store hours, delivery, an order, a third party)
    '¿a qué hora abren?',
    '¿a qué hora cierran?',
    '¿a qué hora es la entrega?',
    '¿cuándo llega mi pedido?',
    'cuándo es la cita del perro con el veterinario',
    // excluded topics even with an anchor word
    '¿cuándo me contactan para el envío?',
    '¿a qué hora me escriben para la entrega de mi pedido?',
    '¿a qué hora atiende una persona en la tienda?',
    '¿cuándo tienen atención en la sucursal?',
    '¿qué día abren para que me atienda una persona?',
    // never a change / cancel (those have their own anchored matchers)
    '¿cuándo puedo cambiar mi cita?',
    '¿a qué hora puedo reagendar la cita?',
    '¿cuándo cancelo la cita?',
    // a question word without an anchor
    '¿a qué hora es?',
    '¿cuándo tienen croquetas?',
    // not short
    `¿a qué hora me escribe el asesor? ${'y también quiero saber muchas cosas más '.repeat(3)}`,
  ])('%j is not', (text) => {
    expect(isLooseAppointmentQuestion(text)).toBe(false);
  });
});

describe('isChangeConfirmation (the "sí" after «¿Quiere cambiarla?»)', () => {
  it.each([
    'sí',
    'Si',
    'sii',
    'sí, por favor',
    'si quiero',
    'sí quiero cambiarla',
    'claro',
    'ok',
    'va',
    'dale',
    'sí gracias',
    '¡Sí!',
    'cámbiala',
    'cambiarla',
  ])('%s', (text) => {
    expect(isChangeConfirmation(text)).toBe(true);
  });

  it.each([
    '',
    'no',
    'no gracias',
    'sí, pero no',
    'ya no',
    'mejor no',
    'hola',
    '1',
    'sí quiero croquetas de pollo para perro adulto',
    'si no me atienden cancelo',
    'cancélala',
    'no, déjala así',
  ])('%j is not', (text) => {
    expect(isChangeConfirmation(text)).toBe(false);
  });
});

describe('S15a: near-appointment replies (parseNearAppointmentReply)', () => {
  describe('case 1: a short acknowledgement', () => {
    it.each([
      'sí',
      'Si',
      'gracias',
      'ok',
      'Ok 👍',
      'perfecto',
      'aquí estoy',
      'estoy al pendiente',
      'de acuerdo',
      '👍',
      '👍🏻',
      'buenos días',
      'Buenos dias, si, gracias, estoy al pendiente.',
      'Buenas tardes, perfecto, muchas gracias',
      'ok gracias',
      'Sí, aquí estoy 🙏',
      'gracias👍',
      'listo, quedo al pendiente',
    ])('%j is an ack', (text) => {
      const expected = /^(?:buenos d[ií]as)$/i.test(text) ? 'greeting' : 'ack';
      expect(parseNearAppointmentReply(text)).toBe(expected);
    });
  });

  describe('a bare greeting', () => {
    it.each(['hola', '¿hola?', 'Buenas tardes', 'hola, buenos días'])(
      '%j is a greeting',
      (text) => {
        expect(parseNearAppointmentReply(text)).toBe('greeting');
      },
    );
  });

  describe('case 2: waiting', () => {
    it.each([
      '¿ya me van a atender?',
      'sigo esperando',
      'nadie me ha escrito',
      '¿a qué hora me atienden?',
      'ya es la hora',
      'Hola, sigo esperando',
      'buenos días, ¿ya me van a atender?',
      'no me han escrito',
      '¿hay alguien ahí?',
    ])('%j is waiting', (text) => {
      expect(parseNearAppointmentReply(text)).toBe('waiting');
    });
  });

  describe('case 3/5: cannot make it (no «cita»)', () => {
    it.each([
      'no voy a poder',
      'Ya no voy a poder',
      'mejor otro día',
      'se me complicó',
      'voy a llegar tarde',
      '¿me pueden escribir más tarde?',
      '¿me pueden escribir a las 10?',
      'me pueden escribir a las 10:30 a. m.',
      'lo siento, se me complicó',
      'disculpe, no voy a poder',
    ])('%j is reschedule', (text) => {
      expect(parseNearAppointmentReply(text)).toBe('reschedule');
    });
  });

  describe('case 4: not needed anymore', () => {
    it.each([
      'ya no lo necesito',
      'ya lo resolví',
      'ya no hace falta',
      'Ya no lo necesito, gracias',
      'ya no es necesario',
    ])('%j is not_needed', (text) => {
      expect(parseNearAppointmentReply(text)).toBe('not_needed');
    });
  });

  describe('everything else is null (the normal flow runs)', () => {
    it.each([
      '',
      '¿tienen croquetas para gato?',
      'sí, quiero croquetas de pollo',
      'gracias, ¿cuánto cuesta el Churu?',
      'no',
      'no gracias',
      'quiero cancelar mi cita',
      'no voy a poder ir a mi cita',
      'quiero cambiar mi cita',
      '¿a qué hora es mi cita?',
      '¿a qué hora abren?',
      'no puedo pagar con tarjeta',
      'ok, agrega 2 por favor',
      '1',
    ])('%j', (text) => {
      expect(parseNearAppointmentReply(text)).toBeNull();
    });
  });
});

describe('S15a case 4: the answer to «¿Quiere que cancele su cita…?»', () => {
  it.each(['sí', 'Si', 'sí, por favor', 'sí, cancélala', 'SÍ', 'claro', 'ok'])(
    '%j is yes',
    (text) => {
      expect(parseCancelAnswer(text)).toBe('yes');
    },
  );
  it.each(['no', 'No, gracias', 'no, mantenla', 'mejor no', 'No'])(
    '%j is no',
    (text) => {
      expect(parseCancelAnswer(text)).toBe('no');
    },
  );
  it.each(['', 'sí pero no', '¿tienen croquetas?', 'quizá', 'sí no'])(
    '%j is neither',
    (text) => {
      expect(parseCancelAnswer(text)).toBeNull();
    },
  );
});
