import type { ReplyHandlers, ReplyResult, TurnKind } from '../ai/conversation';
import {
  CallSession,
  EXPERIMENT_OPENER,
  EXPERIMENT_REPLY_DELAY_MS,
  EXPERIMENT_THINKING_ACK_MS,
  HOLD_ON_WAIT_MS,
  isHoldOn,
  OPENER_GO_AHEAD,
} from './call-session';
import { experimentFor } from './experiment';

/*
 * Prueba de voz por sucursal (28 dic., solo Tuscaloosa): apertura sin comas y "Yes I'm ready!" a la segunda,
 * lo que el cliente le dice a otra persona se ignora, 12 s tras "one second", el modelo arranca durante la
 * espera y el relleno solo si el modelo tarda.
 */
function makeSession(opts: {
  experiment?: boolean;
  reply?: (text: string) => string;
  modelMs?: number;
  kind?: TurnKind;
  hasItems?: boolean;
  aside?: (text: string) => boolean;
  silenceMs?: number;
  pauseMs?: number;
}) {
  const said: [number, string][] = [];
  const logs: string[] = [];
  const asked: string[] = [];
  const ref: { s?: CallSession } = {};
  const voice = { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' };
  const experiment = opts.experiment ?? true;
  const session = new CallSession(
    { callControlId: 'v3:tusc', from: '+12055550000', to: '+12059814750' },
    {
      commands: {
        answer: () => Promise.resolve(),
        speak: (_id, text) => {
          said.push([Date.now(), text]);
          const words = text.split(/\s+/).length;
          setTimeout(() => ref.s?.onSpeakStarted(), 300);
          setTimeout(() => ref.s?.onSpeakEnded(), 300 + words * 300);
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
          hasItems: opts.hasItems ?? false,
          closingStep: 'ordering' as const,
          classifyTurn: () =>
            new Promise<TurnKind>((r) =>
              setTimeout(() => r(opts.kind ?? 'none'), 300),
            ),
          isAside: (t: string) =>
            new Promise<boolean>((r) =>
              setTimeout(() => r(opts.aside?.(t) ?? false), 300),
            ),
          reply: (t: string, h: ReplyHandlers, signal: AbortSignal) =>
            new Promise<ReplyResult>((resolve, reject) => {
              asked.push(t);
              setTimeout(() => {
                if (signal.aborted) return reject(new Error('aborted'));
                const out = opts.reply?.(t) ?? 'Perfect, anything else?';
                h.onToken(out);
                h.onFlush?.();
                resolve({ spoken: out, endCall: false, transfer: false });
              }, opts.modelMs ?? 1_000);
            }),
        }),
      greeting: 'Hi',
      voice: { en: voice, es: voice },
      stt: { engine: 'Deepgram', model: 'nova-3' },
      silenceMs: opts.silenceMs ?? 0,
      pauseMs: opts.pauseMs ?? 0,
      replyDelayMs: experiment ? EXPERIMENT_REPLY_DELAY_MS : 800,
      hangupGraceMs: 0,
      thinkingAckMs: experiment ? EXPERIMENT_THINKING_ACK_MS : 400,
      experiment,
      transferTarget: () => Promise.resolve(null),
      log: (m) => logs.push(m),
      error: (m) => logs.push(`ERROR ${m}`),
    },
  );
  ref.s = session;
  return { session, said, logs, asked };
}

const lines = (said: [number, string][]) => said.map(([, t]) => t);

describe('Prueba solo en Tuscaloosa', () => {
  it('por omisión solo la sucursal 5; CALL_EXPERIMENT_LOCATIONS la cambia o la apaga', () => {
    expect(experimentFor(5, {})).toBe(true);
    expect(experimentFor(1, {})).toBe(false);
    expect(experimentFor(2, { CALL_EXPERIMENT_LOCATIONS: '5, 2' })).toBe(true);
    expect(experimentFor(5, { CALL_EXPERIMENT_LOCATIONS: '' })).toBe(false);
    expect(experimentFor(undefined, {})).toBe(false);
  });
});

describe('Apertura (prueba)', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());

  it('"Can I place a pickup order?": "Yes! Go ahead." y la segunda vez "Yes I\'m ready!"', async () => {
    const { session, said } = makeSession({});
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('Can I place a pickup order?', true);
    await jest.advanceTimersByTimeAsync(3_000);
    expect(lines(said)).toContain(EXPERIMENT_OPENER.en[0]);
    expect(EXPERIMENT_OPENER.en[0]).not.toContain(',');
    session.onTranscript('Yes. I would like to place a pickup order.', true);
    await jest.advanceTimersByTimeAsync(3_000);
    expect(lines(said)).toContain(EXPERIMENT_OPENER.en[1]);
    expect(EXPERIMENT_OPENER.en[1]).not.toContain(',');
    session.dispose();
  });

  it('las demás sucursales siguen igual: "Sure, go ahead." y la segunda vez se queda escuchando', async () => {
    const { session, said } = makeSession({ experiment: false });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('Can I place a pickup order?', true);
    await jest.advanceTimersByTimeAsync(3_000);
    session.onTranscript('I would like to place a pickup order.', true);
    await jest.advanceTimersByTimeAsync(3_000);
    expect(lines(said).filter((t) => t !== 'Hi')).toEqual([OPENER_GO_AHEAD.en]);
    session.dispose();
  });
});

describe('"One second" (prueba)', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());

  it('reconoce las formas de pedir un momento', () => {
    for (const t of [
      'sorry. One second.',
      'Hold on.',
      'give me a minute',
      'Un momento por favor',
      'Espéreme',
    ])
      expect(isHoldOn(t)).toBe(true);
    expect(isHoldOn('Can I get a second bowl?')).toBe(false);
  });

  // Leeds, 28 dic. 12:09: "No rush at all, take your time." y a los 1.3 s de pausa ya le preguntaba
  // "Would you like to place an order?".
  it('tras "sorry, one second" no se le vuelve a preguntar antes de 12 s', async () => {
    const { session, asked } = makeSession({
      reply: (t) =>
        /second/i.test(t)
          ? 'No rush at all, take your time.'
          : 'Would you like to place an order?',
      silenceMs: 6_000,
      pauseMs: 1_300,
      hasItems: true,
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('Sorry. One second.', true);
    await jest.advanceTimersByTimeAsync(4_000);
    session.onSpeakEnded(); // como en call-session.spec: terminó de sonar y empieza a contar el silencio
    await jest.advanceTimersByTimeAsync(6_000);
    expect(asked.filter((t) => /^\[(pause|silence)\]$/.test(t))).toHaveLength(
      0,
    );
    await jest.advanceTimersByTimeAsync(HOLD_ON_WAIT_MS);
    expect(
      asked.filter((t) => /^\[(pause|silence)\]$/.test(t)).length,
    ).toBeGreaterThan(0);
    session.dispose();
  });
});

describe('"One second" en las demás sucursales', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());
  it('sigue como hoy: a la pausa corta ya se le vuelve a preguntar', async () => {
    const { session, asked } = makeSession({
      experiment: false,
      reply: (t) =>
        /second/i.test(t)
          ? 'No rush at all, take your time.'
          : 'Would you like to place an order?',
      silenceMs: 6_000,
      pauseMs: 1_300,
      hasItems: true,
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('Sorry. One second.', true);
    await jest.advanceTimersByTimeAsync(4_000);
    session.onSpeakEnded();
    await jest.advanceTimersByTimeAsync(3_000);
    expect(asked).toContain('[pause]');
    session.dispose();
  });
});

describe('Le habla a otra persona (prueba)', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());

  it('"Don\'t you hush so I can talk" encima de la respuesta: se ignora y la respuesta sale', async () => {
    const { session, said, logs, asked } = makeSession({
      reply: () => 'Perfect, anything else?',
      modelMs: 1_200,
      kind: 'order',
      hasItems: true,
      aside: (t) => /hush|do you need some help/i.test(t),
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('Yes. Ginger dressing.', true);
    await jest.advanceTimersByTimeAsync(600);
    session.onTranscript("Don't you hush so I can talk.", true);
    await jest.advanceTimersByTimeAsync(400);
    session.onTranscript('Sir, do you need some help?', true);
    await jest.advanceTimersByTimeAsync(4_000);
    expect(lines(said)).toContain('Perfect, anything else?');
    expect(asked).toEqual(['Yes. Ginger dressing.']);
    expect(
      logs.filter((l) => l.includes('le habla a otra persona, se ignora')),
    ).toHaveLength(2);
    session.dispose();
  });

  it('si sí es para la IA, se atiende como siempre (se junta)', async () => {
    const { session, asked } = makeSession({
      modelMs: 1_200,
      kind: 'order',
      hasItems: true,
      aside: () => false,
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('A chicken bowl', true);
    await jest.advanceTimersByTimeAsync(600);
    session.onTranscript('with steamed rice', true);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(asked.at(-1)).toMatch(/steamed rice/);
    session.dispose();
  });
});

describe('Tiempos (prueba)', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());

  it('el modelo arranca al llegar la frase y la respuesta suena ~0.4 s + modelo después (antes 0.8 s + modelo)', async () => {
    const first = async (experiment: boolean) => {
      const { session, said } = makeSession({
        experiment,
        modelMs: 1_300,
        kind: 'order',
        hasItems: true,
      });
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(2_000);
      const t0 = Date.now();
      session.onTranscript('A chicken bowl, please.', true);
      await jest.advanceTimersByTimeAsync(4_000);
      const hit = said.find(([, t]) => /anything else/i.test(t))!;
      session.dispose();
      return hit[0] - t0;
    };
    const before = await first(false);
    jest.useRealTimers();
    jest.useFakeTimers({ now: 0 });
    const after = await first(true);
    expect(before).toBeGreaterThanOrEqual(2_100); // 800 + 1300
    expect(after).toBeLessThanOrEqual(1_400); // arrancó al llegar la frase
    expect(after).toBeLessThan(before - 700);
  });

  it('si sigue hablando en la espera, se tira la respuesta adelantada sin entrar a "modo escucha"', async () => {
    const { session, asked, logs } = makeSession({
      modelMs: 1_000,
      kind: 'order',
      hasItems: true,
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    for (const piece of [
      'Can I get',
      'a steak and shrimp',
      'with fried rice',
    ]) {
      session.onTranscript(piece, true);
      await jest.advanceTimersByTimeAsync(300);
    }
    await jest.advanceTimersByTimeAsync(5_000);
    expect(logs.some((l) => l.includes('modo escucha'))).toBe(false);
    expect(asked.at(-1)).toMatch(/fried rice/);
    session.dispose();
  });

  it('modelo rápido (1.3 s): no suena relleno, solo la respuesta (sin ráfaga)', async () => {
    const { session, said } = makeSession({
      modelMs: 1_300,
      kind: 'order',
      hasItems: true,
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('A chicken bowl, please.', true);
    await jest.advanceTimersByTimeAsync(4_000);
    expect(lines(said).filter((t) => t !== 'Hi')).toEqual([
      'Perfect, anything else?',
    ]);
    session.dispose();
  });

  it('modelo lento (3 s): suena el relleno y la respuesta va sin su "Okay,"', async () => {
    const { session, said } = makeSession({
      modelMs: 3_000,
      kind: 'done',
      hasItems: true,
      reply: () => "Okay, let's confirm your order: one Chicken Bowl.",
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript("That's it.", true);
    await jest.advanceTimersByTimeAsync(6_000);
    const out = lines(said).filter((t) => t !== 'Hi');
    expect(out).toHaveLength(2);
    expect(out[1]).toBe("Let's confirm your order: one Chicken Bowl.");
    session.dispose();
  });
});
