import { parseSuppressionConfig } from './suppression-config';
import type { ReplyHandlers, ReplyResult } from '../ai/conversation';
import { Conversation } from '../ai/conversation';
import type { CallCommands } from '../telnyx/call-commands';
import {
  CallSession,
  ConversationLike,
  FILLER_GAP_MIN_MS,
  isOpenerTail,
  sameQuestion,
  LEAD_ACK_ANYTHING,
  TELNYX_SPEAK_LAG_MS,
  THINKING_ACK_MS,
} from './call-session';

const match = (names: string[], text: string): string | undefined => {
  const conv = Object.create(Conversation.prototype) as Conversation;
  conv.menuNames = names;
  return conv.matchItem(text);
};

describe('Conversation.matchItem (platillo dicho tal cual)', () => {
  const menu = [
    'Steak Bowl',
    'Chicken',
    'Chicken Teriyaki Bowl',
    'Steak & Shrimp Combo',
    'Spring Rolls',
  ];
  it('reconoce un platillo nombrado completo', () => {
    expect(match(menu, 'Yeah, can I get a steak bowl?')).toBe('Steak Bowl');
    expect(match(menu, 'one steak and shrimp combo please')).toBe(
      'Steak & Shrimp Combo',
    );
  });
  it('el nombre más largo gana sobre uno contenido en él', () => {
    expect(match(menu, 'a chicken teriyaki bowl with steamed rice')).toBe(
      'Chicken Teriyaki Bowl',
    );
  });
  it('varios platillos, o ninguno completo: no se arriesga', () => {
    expect(match(menu, 'a steak bowl and spring rolls')).toBeUndefined();
    expect(match(menu, 'let me do a steak and shrimp')).toBeUndefined();
    expect(match(menu, 'I want to place an order')).toBeUndefined();
  });
});

describe('Tiempos del relleno (descuentan lo que tarda Telnyx)', () => {
  it('la primera frase se manda para oírse a los 2 s y la siguiente a los 2.5 s', () => {
    expect(TELNYX_SPEAK_LAG_MS).toBe(800);
    expect(THINKING_ACK_MS + TELNYX_SPEAK_LAG_MS).toBe(1200);
    expect(FILLER_GAP_MIN_MS + TELNYX_SPEAK_LAG_MS).toBe(2500);
  });
});

describe('Relleno con contexto', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());

  function run(matchItem?: string) {
    const said: [number, string][] = [];
    // eslint-disable-next-line prefer-const -- se asigna abajo; speak lo usa después
    let session!: CallSession;
    const commands: CallCommands = {
      answer: () => Promise.resolve(),
      speak: (_id, text) => {
        said.push([Date.now(), text]);
        setTimeout(() => session.onSpeakEnded(), 500);
        return Promise.resolve();
      },
      startTranscription: () => Promise.resolve(),
      stopTranscription: () => Promise.resolve(),
      transfer: () => Promise.resolve(),
      hangup: () => Promise.resolve(),
    };
    const conversation: ConversationLike = {
      language: 'en',
      matchItem: () => matchItem,
      // Sin clasificador: con un platillo reconocido la frase sale igual a tiempo.
      reply(_t: string, h: ReplyHandlers, signal: AbortSignal) {
        return new Promise<ReplyResult>((resolve, reject) => {
          const t = setTimeout(() => {
            h.onTool?.('set_order_item');
            h.onToken('Perfect, anything else?');
            resolve({
              spoken: 'Perfect, anything else?',
              endCall: false,
              transfer: false,
            });
          }, 3000);
          signal.addEventListener('abort', () => {
            clearTimeout(t);
            reject(new Error('aborted'));
          });
        });
      },
    };
    const voice = { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' };
    session = new CallSession(
      { callControlId: 'v3:c', from: '+1', to: '+2' },
      {
        commands,
        startConversation: () => Promise.resolve(conversation),
        greeting: 'Hi',
        voice: { en: voice, es: voice },
        stt: { engine: 'Deepgram', model: 'deepgram/nova-3' },
        silenceMs: 0,
        pauseMs: 0,
        // Igual que producción (CALL_REPLY_DELAY_MS=800).
        replyDelayMs: 800,
        hangupGraceMs: 0,
        transferTarget: () => Promise.resolve(null),
        log: () => undefined,
        error: () => undefined,
      },
    );
    return { session, said };
  }

  it('no repite el platillo (Homewood 19 dic 3:41); se manda 1.2 s después de que el cliente termina (se oye a los ~2 s)', async () => {
    const { session, said } = run('Steak Bowl');
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(600);
    const t0 = Date.now();
    session.onTranscript('Can I get a steak bowl?', true);
    await jest.advanceTimersByTimeAsync(5000);
    const filler = said.find(([, t]) => /writing that down/i.test(t));
    expect(filler?.[1]).toBe('Writing that down.');
    // Nunca el nombre del platillo en el relleno.
    expect(
      said.some(([, t]) => /steak bowl/i.test(t) && /writing/i.test(t)),
    ).toBe(false);
    expect(filler![0] - t0).toBeGreaterThanOrEqual(1100);
    expect(filler![0] - t0).toBeLessThanOrEqual(1300);
  });

  it('sin platillo reconocido no adivina (espera al clasificador / herramienta)', async () => {
    const { session, said } = run(undefined);
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(600);
    session.onTranscript('let me do a steak and shrimp', true);
    await jest.advanceTimersByTimeAsync(5000);
    expect(said.some(([, t]) => /Steak.*writing/.test(t))).toBe(false);
  });
});

describe('Prueba en vivo del 19 dic, 00:03', () => {
  it('isOpenerTail: cortesías sueltas sí, pedidos no', () => {
    for (const t of ['Please.', 'Thank you.', 'Okay, thanks', 'Yes please'])
      expect([t, isOpenerTail(t)]).toEqual([t, true]);
    for (const t of ['Can I get a steak bowl?', 'Sushi.', 'Yes, a combo'])
      expect([t, isOpenerTail(t)]).toEqual([t, false]);
  });
  it('LEAD_ACK_ANYTHING quita el acuse y deja la pregunta', () => {
    const r = 'Perfect, anything else?'.replace(LEAD_ACK_ANYTHING, '');
    expect(r.charAt(0).toUpperCase() + r.slice(1)).toBe('Anything else?');
  });
});

describe('Prueba en vivo del 19 dic, 00:18 (pregunta doble)', () => {
  it('sameQuestion: misma aclaración con otras palabras', () => {
    expect(
      sameQuestion(
        'Did you mean the Shrimp Bowl or the Steak Bowl?',
        'Was that the Shrimp Bowl or the Steak Bowl?',
      ),
    ).toBe(true);
    expect(
      sameQuestion(
        'Did you mean the Shrimp Bowl or the Steak Bowl?',
        'How would you like your steak cooked?',
      ),
    ).toBe(false);
    expect(sameQuestion(undefined, 'Anything else?')).toBe(false);
  });
});

describe('Misma pregunta seguida: "Sorry, could you repeat that?"', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());
  it('la segunda vez no repite la pregunta entera; espera 1 s de silencio y pide que lo repita', async () => {
    const said: [number, string][] = [];
    const answers = [
      'Did you mean the Shrimp Bowl or the Steak Bowl?',
      'Was that the Shrimp Bowl or the Steak Bowl?',
    ];
    const ref: { s?: CallSession } = {};
    const voice = { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' };
    const session = new CallSession(
      { callControlId: 'v3:q', from: '+1', to: '+2' },
      {
        commands: {
          answer: () => Promise.resolve(),
          speak: (_id, text) => {
            said.push([Date.now(), text]);
            setTimeout(() => ref.s?.onSpeakEnded(), 800);
            return Promise.resolve();
          },
          startTranscription: () => Promise.resolve(),
          stopTranscription: () => Promise.resolve(),
          transfer: () => Promise.resolve(),
          hangup: () => Promise.resolve(),
        },
        startConversation: () =>
          Promise.resolve({
            language: 'en' as const,
            reply: (_t: string, h: ReplyHandlers) => {
              const a = answers.shift() ?? 'Okay.';
              h.onToken(a);
              return Promise.resolve({
                spoken: a,
                endCall: false,
                transfer: false,
              });
            },
          }),
        greeting: 'Hi',
        voice: { en: voice, es: voice },
        stt: { engine: 'Deepgram', model: 'nova-3' },
        silenceMs: 0,
        pauseMs: 0,
        replyDelayMs: 0,
        hangupGraceMs: 0,
        thinkingAckMs: 0,
        transferTarget: () => Promise.resolve(null),
        log: () => undefined,
        error: () => undefined,
      },
    );
    ref.s = session;
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(1000);
    session.onTranscript('can I get a strip bowl', true);
    await jest.advanceTimersByTimeAsync(3000);
    const t = Date.now();
    session.onTranscript('and that is all', true);
    await jest.advanceTimersByTimeAsync(4000);
    const texts = said.map(([, x]) => x);
    expect(texts).toEqual([
      'Hi',
      'Did you mean the Shrimp Bowl or the Steak Bowl?',
      'Sorry, could you repeat that?',
    ]);
    expect(said[2][0] - t).toBeGreaterThanOrEqual(1000);
    session.dispose();
  });
});

describe('Misma pregunta del pedido (Hoover 19 dic, 4:45 pm): se dice tal cual', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());
  it('el término del steak otra vez no se cambia por "Sorry, could you repeat that?"', async () => {
    const said: [number, string][] = [];
    const answers = [
      'How would you like the steak cooked?',
      'Sorry, I have your order. How would you like the steak cooked?',
    ];
    const ref: { s?: CallSession } = {};
    const voice = { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' };
    const session = new CallSession(
      { callControlId: 'v3:q', from: '+1', to: '+2' },
      {
        commands: {
          answer: () => Promise.resolve(),
          speak: (_id, text) => {
            said.push([Date.now(), text]);
            setTimeout(() => ref.s?.onSpeakEnded(), 800);
            return Promise.resolve();
          },
          startTranscription: () => Promise.resolve(),
          stopTranscription: () => Promise.resolve(),
          transfer: () => Promise.resolve(),
          hangup: () => Promise.resolve(),
        },
        startConversation: () =>
          Promise.resolve({
            language: 'en' as const,
            reply: (_t: string, h: ReplyHandlers) => {
              const a = answers.shift() ?? 'Okay.';
              h.onToken(a);
              return Promise.resolve({
                spoken: a,
                endCall: false,
                transfer: false,
              });
            },
          }),
        greeting: 'Hi',
        voice: { en: voice, es: voice },
        stt: { engine: 'Deepgram', model: 'nova-3' },
        silenceMs: 0,
        pauseMs: 0,
        replyDelayMs: 0,
        hangupGraceMs: 0,
        thinkingAckMs: 0,
        transferTarget: () => Promise.resolve(null),
        log: () => undefined,
        error: () => undefined,
      },
    );
    ref.s = session;
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(1000);
    session.onTranscript('a steak and shrimp combo', true);
    await jest.advanceTimersByTimeAsync(3000);
    const t = Date.now();
    session.onTranscript('I already gave you', true);
    await jest.advanceTimersByTimeAsync(4000);
    const texts = said.map(([, x]) => x);
    expect(texts).toEqual([
      'Hi',
      'How would you like the steak cooked?',
      'Sorry, I have your order.',
      'How would you like the steak cooked?',
    ]);
    void t;
    session.dispose();
  });
});

describe('Relleno y respuesta nunca encimados (Nick, 19 dic)', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());
  function setupCall(modelMs: number, speakLagMs: number) {
    const sent: { text: string; stop?: string }[] = [];
    const ref: { s?: CallSession } = {};
    const voice = { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' };
    const session = new CallSession(
      { callControlId: 'v3:p', from: '+1', to: '+2' },
      {
        commands: {
          answer: () => Promise.resolve(),
          speak: (_id, text, o) => {
            sent.push({ text, stop: o.stop });
            setTimeout(() => ref.s?.onSpeakStarted(), speakLagMs);
            setTimeout(() => ref.s?.onSpeakEnded(), speakLagMs + 1200);
            return Promise.resolve();
          },
          startTranscription: () => Promise.resolve(),
          stopTranscription: () => Promise.resolve(),
          transfer: () => Promise.resolve(),
          hangup: () => Promise.resolve(),
        },
        startConversation: () =>
          Promise.resolve({
            language: 'en' as const,
            matchItem: () => 'Steak Bowl',
            reply: (_t: string, h: ReplyHandlers) =>
              new Promise<ReplyResult>((resolve) =>
                setTimeout(() => {
                  h.onToken('Perfect, anything else?');
                  resolve({
                    spoken: 'Perfect, anything else?',
                    endCall: false,
                    transfer: false,
                  });
                }, modelMs),
              ),
          }),
        greeting: 'Hi',
        voice: { en: voice, es: voice },
        stt: { engine: 'Deepgram', model: 'nova-3' },
        silenceMs: 0,
        pauseMs: 0,
        replyDelayMs: 0,
        hangupGraceMs: 0,
        transferTarget: () => Promise.resolve(null),
        log: () => undefined,
        error: () => undefined,
      },
    );
    ref.s = session;
    return { session, sent };
  }

  it('el relleno ya mandado nunca se corta: la respuesta va después, sin stop', async () => {
    const { session, sent } = setupCall(1500, 1000);
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(3000);
    session.onTranscript('can I get a steak bowl', true);
    await jest.advanceTimersByTimeAsync(4000);
    const reply = sent.find((x) => /anything else/i.test(x.text));
    expect(sent.some((x) => /writing that down/i.test(x.text))).toBe(true);
    expect(reply?.stop).toBeUndefined();
    session.dispose();
  });

  it('el relleno ya está sonando: la respuesta espera en cola, sin cortarlo', async () => {
    const { session, sent } = setupCall(2500, 300);
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(3000);
    session.onTranscript('can I get a steak bowl', true);
    await jest.advanceTimersByTimeAsync(5000);
    const reply = sent.find((x) => /anything else/i.test(x.text));
    expect(reply).toBeDefined();
    expect(reply?.stop).toBeUndefined();
    session.dispose();
  });
});

describe('No cuelga a media despedida (prueba del 19 dic, 01:35)', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());
  it('aunque llegue un fin de voz de más, espera a que termine de sonar la despedida', async () => {
    let hungAt = 0;
    const ref: { s?: CallSession } = {};
    const voice = { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' };
    const bye =
      'Thank you, Nick! It will be ready in about 10 to 15 minutes. Have a great day!';
    const session = new CallSession(
      { callControlId: 'v3:h', from: '+1', to: '+2' },
      {
        commands: {
          answer: () => Promise.resolve(),
          speak: () => Promise.resolve(),
          startTranscription: () => Promise.resolve(),
          stopTranscription: () => Promise.resolve(),
          transfer: () => Promise.resolve(),
          hangup: () => ((hungAt = Date.now()), Promise.resolve()),
        },
        startConversation: () =>
          Promise.resolve({
            language: 'en' as const,
            orderConfirmed: true,
            reply: (_t: string, h: ReplyHandlers) => {
              h.onToken(bye);
              return Promise.resolve({
                spoken: bye,
                endCall: true,
                transfer: false,
              });
            },
          }),
        greeting: 'Hi',
        voice: { en: voice, es: voice },
        stt: { engine: 'Deepgram', model: 'nova-3' },
        silenceMs: 0,
        pauseMs: 0,
        replyDelayMs: 0,
        hangupGraceMs: 0,
        guardSpeechEnd: true,
        transferTarget: () => Promise.resolve(null),
        log: () => undefined,
        error: () => undefined,
      },
    );
    ref.s = session;
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(100);
    session.onSpeakEnded(); // saludo
    // (con orderConfirmed la sesión ya no atiende al cliente: se simula la despedida directo)
    const s = session as unknown as { respond(t: string): Promise<void> };
    const t0 = Date.now();
    await s.respond('Yes it is');
    // Llegan fines de voz de más enseguida (relleno cortado): el conteo se adelanta.
    for (let i = 0; i < 4; i++) session.onSpeakEnded();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(hungAt - t0).toBeGreaterThanOrEqual(
      800 + bye.split(/\s+/).length * 380 - 50,
    );
    session.dispose();
  });
});

describe('NOISE_SUPPRESSION_CONFIG', () => {
  it('se lee como JSON; vacío o inválido queda sin ajustes', () => {
    expect(
      parseSuppressionConfig('{"family":"quail","enhancement_level":0.5}'),
    ).toEqual({ family: 'quail', enhancement_level: 0.5 });
    expect(parseSuppressionConfig('')).toBeUndefined();
    expect(parseSuppressionConfig('no json')).toBeUndefined();
    expect(parseSuppressionConfig('[1]')).toBeUndefined();
  });
});
