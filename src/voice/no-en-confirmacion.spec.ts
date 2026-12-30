import type { ReplyHandlers, ReplyResult, TurnKind } from '../ai/conversation';
import { CallSession, WRONG_ORDER_LINE } from './call-session';

/*
 * "No" durante la lectura del pedido o al contestar "Does that sound right?" (Homewood, 28 dic., pedido 111: "Yes.
 * And yes. No." y la IA siguió con "Is this under Adams?"): la IA pregunta "Is there something wrong with the
 * order?" y no pide el nombre ni confirma.
 */
function makeSession(opts: {
  reply?: (t: string) => string;
  kind?: TurnKind;
  answering?: boolean;
  changesOrder?: boolean;
}) {
  const said: string[] = [];
  const logs: string[] = [];
  const asked: string[] = [];
  const wrong: string[] = [];
  const replaced: string[] = [];
  const ref: { s?: CallSession } = {};
  const voice = { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' };
  const state = { answering: opts.answering ?? true, version: 'v1' };
  const session = new CallSession(
    { callControlId: 'v3:hw', from: '+12059996189', to: '+12059697256' },
    {
      commands: {
        answer: () => Promise.resolve(),
        speak: (_id, text) => {
          said.push(text);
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
          hasItems: true,
          get closingStep() {
            return 'readback' as const;
          },
          get answeringReadBack() {
            return state.answering;
          },
          get orderVersion() {
            return state.version;
          },
          noteWrongOrder: (c: string, l: string) => {
            wrong.push(c);
            state.answering = false;
            void l;
          },
          replaceLastReply: (l: string) => replaced.push(l),
          classifyTurn: () =>
            new Promise<TurnKind>((r) =>
              setTimeout(() => r(opts.kind ?? 'confirm'), 300),
            ),
          reply: (t: string, h: ReplyHandlers, signal: AbortSignal) =>
            new Promise<ReplyResult>((resolve, reject) => {
              asked.push(t);
              setTimeout(() => {
                if (signal.aborted) return reject(new Error('aborted'));
                if (opts.changesOrder) state.version = 'v2';
                const out = opts.reply?.(t) ?? 'Is this under Adams?';
                h.onToken(out);
                h.onFlush?.();
                resolve({ spoken: out, endCall: false, transfer: false });
              }, 1_000);
            }),
        }),
      greeting: 'Hi',
      voice: { en: voice, es: voice },
      stt: { engine: 'Deepgram', model: 'nova-3' },
      silenceMs: 0,
      pauseMs: 0,
      replyDelayMs: 300,
      hangupGraceMs: 0,
      thinkingAckMs: 400,
      transferTarget: () => Promise.resolve(null),
      log: (m) => logs.push(m),
      error: (m) => logs.push(`ERROR ${m}`),
    },
  );
  ref.s = session;
  return { session, said, logs, asked, wrong, replaced, state };
}

describe('"No" al contestar la lectura del pedido', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());

  it.each(['No.', 'Yes. And yes. No.', "That's not right.", 'Nope'])(
    '"%s": "Is there something wrong with the order?" sin pasar por el modelo',
    async (text) => {
      const { session, said, asked, wrong } = makeSession({});
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(2_000);
      session.onTranscript(text, true);
      // "Yes. And…" puede parecer frase a medias: se le dan hasta 4 s para terminar.
      await jest.advanceTimersByTimeAsync(6_000);
      expect(said).toContain(WRONG_ORDER_LINE.en);
      expect(said.some((t) => /under Adams/.test(t))).toBe(false);
      expect(asked).toEqual([]);
      expect(wrong).toEqual([text]);
      session.dispose();
    },
  );

  it('"Yes." normal: sigue con el nombre (lo decide el modelo)', async () => {
    const { session, said } = makeSession({});
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('Yes.', true);
    await jest.advanceTimersByTimeAsync(4_000);
    expect(said).toContain('Is this under Adams?');
    session.dispose();
  });

  it('el clasificador dice "change" y el modelo iba a pedir el nombre: se dice la pregunta fija', async () => {
    const { session, said, replaced } = makeSession({ kind: 'change' });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('Hmm, actually the chicken one', true);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(said).toContain(WRONG_ORDER_LINE.en);
    expect(said.some((t) => /under Adams/.test(t))).toBe(false);
    expect(said.some((t) => /placing your order/i.test(t))).toBe(false);
    expect(replaced).toEqual([WRONG_ORDER_LINE.en]);
    session.dispose();
  });

  it('"change" y el modelo ya hizo el cambio (vuelve a leer): se deja su respuesta', async () => {
    const reread =
      "Okay, let's confirm your order: one Steak Bowl. Your total is twelve dollars before tax. Does that sound right?";
    const { session, said } = makeSession({
      kind: 'change',
      changesOrder: true,
      reply: () => reread,
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('Make it a steak bowl instead', true);
    await jest.advanceTimersByTimeAsync(6_000);
    expect(said).not.toContain(WRONG_ORDER_LINE.en);
    expect(said.join(' ')).toMatch(/Steak Bowl/);
    session.dispose();
  });

  it('un "No" dicho mientras se lee el pedido: la lectura termina y luego la pregunta fija', async () => {
    const reading =
      "Okay, let's confirm your order: two Steak Bowls with fried rice, medium well, and one Teriyaki Chicken Bowl. Your total is twenty-eight dollars before tax. Does that sound right?";
    const { session, said, state } = makeSession({ reply: () => reading });
    state.answering = false;
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript("That's it.", true);
    await jest.advanceTimersByTimeAsync(2_500); // la lectura empieza a sonar
    state.answering = true; // ya quedó leída en la conversación
    session.onTranscript('No.', true);
    await jest.advanceTimersByTimeAsync(300);
    expect(said).not.toContain(WRONG_ORDER_LINE.en); // no se corta la lectura
    await jest.advanceTimersByTimeAsync(15_000);
    expect(said.at(-1)).toBe(WRONG_ORDER_LINE.en);
    session.dispose();
  });
});
