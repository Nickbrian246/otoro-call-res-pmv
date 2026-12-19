import type { ReplyHandlers, ReplyResult } from '../ai/conversation';
import { CallSession, isMenuQuestion } from './call-session';
import { CallerVad, VAD_HANGOVER_MS, VAD_MIN_RMS, vadFor } from './vad';

describe('CallerVad (energía del audio cada 20 ms)', () => {
  it('ruido de fondo bajo no cuenta; voz sí; una pausa corta entre palabras no la corta', () => {
    const events: boolean[] = [];
    const vad = new CallerVad((t) => events.push(t));
    for (let i = 0; i < 50; i++) vad.frame(120); // 1 s de ruido de fondo
    expect(vad.talking).toBe(false);
    for (let i = 0; i < 10; i++) vad.frame(3000); // 200 ms de voz
    expect(vad.talking).toBe(true);
    for (let i = 0; i < 10; i++) vad.frame(150); // pausa de 200 ms: sigue "hablando"
    expect(vad.talking).toBe(true);
    for (let i = 0; i < 25; i++) vad.frame(1200); // "aaaa" alargada, más suave
    expect(vad.talking).toBe(true);
    for (let i = 0; i < VAD_HANGOVER_MS / 20 + 1; i++) vad.frame(100);
    expect(vad.talking).toBe(false);
    expect(events[0]).toBe(true);
    expect(events.at(-1)).toBe(false);
  });

  it('un clic de 20-40 ms no es voz', () => {
    const vad = new CallerVad(() => undefined);
    for (let i = 0; i < 20; i++) vad.frame(100);
    vad.frame(5000);
    vad.frame(5000);
    vad.frame(100);
    expect(vad.talking).toBe(false);
  });

  it('con ruido de fondo alto (TV), la voz tiene que sobresalir', () => {
    const vad = new CallerVad(() => undefined);
    for (let i = 0; i < 200; i++) vad.frame(800); // 4 s de ruido continuo
    for (let i = 0; i < 10; i++) vad.frame(1000); // apenas encima del ruido: no
    expect(vad.talking).toBe(false);
    for (let i = 0; i < 10; i++) vad.frame(4000); // voz clara
    expect(vad.talking).toBe(true);
  });

  it('decodifica µ-law real (silencio = 0xFF)', () => {
    const vad = new CallerVad(() => undefined);
    vad.feedBase64(Buffer.alloc(160 * 10, 0xff).toString('base64'));
    expect(vad.talking).toBe(false);
    expect(VAD_MIN_RMS).toBeGreaterThan(0);
  });

  it('vadFor: todos o solo números de prueba', () => {
    expect(
      vadFor('+529931884465', { CALL_VAD_CALLERS: '+52 993 188 4465' }),
    ).toBe(true);
    expect(vadFor('+12055550000', { CALL_VAD_CALLERS: '+529931884465' })).toBe(
      false,
    );
    expect(vadFor('+12055550000', { CALL_VAD: 'all' })).toBe(true);
    expect(vadFor('+12055550000', {})).toBe(false);
  });
});

describe('CallSession con detección de voz: no contesta mientras el cliente vocaliza', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());

  it('"Yes, I wanna order… aaa… the chicken": la frase cerrada por Deepgram espera a que se calle', async () => {
    const said: [number, string][] = [];
    const asked: string[] = [];
    const ref: { s?: CallSession } = {};
    const voice = { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' };
    const session = new CallSession(
      { callControlId: 'v3:vad', from: '+1', to: '+2' },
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
            reply: (t: string, h: ReplyHandlers) => {
              asked.push(t);
              h.onToken('Perfect, anything else?');
              return Promise.resolve<ReplyResult>({
                spoken: 'Perfect, anything else?',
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
        replyDelayMs: 800,
        hangupGraceMs: 0,
        transferTarget: () => Promise.resolve(null),
        log: () => undefined,
        error: () => undefined,
      },
    );
    ref.s = session;
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(1000);
    // Deepgram cierra "the chicken and steak" aunque el cliente sigue con "aaaa…" (vocal alargada).
    session.onCallerVoice(true);
    session.onTranscript('the chicken and steak', true);
    for (let i = 0; i < 20; i++) {
      await jest.advanceTimersByTimeAsync(200);
      session.onCallerVoice(true); // 4 s más vocalizando
    }
    expect(said.map(([, t]) => t)).toEqual(['Hi']);
    session.onTranscript('hibachi combo', true);
    session.onCallerVoice(false); // ya se calló
    await jest.advanceTimersByTimeAsync(3000);
    expect(asked).toEqual(['the chicken and steak hibachi combo']);
    expect(said.map(([, t]) => t)).toEqual(['Hi', 'Perfect, anything else?']);
    session.dispose();
  });
});

describe('Prueba en vivo 19 dic 02:31: ruido de la línea no deja a la IA callada', () => {
  it('un ruido parejo por encima del mínimo se vuelve fondo en ~3-4 s', () => {
    const vad = new CallerVad(() => undefined);
    for (let i = 0; i < 20; i++) vad.frame(100);
    for (let i = 0; i < 200; i++) vad.frame(500); // 4 s de ruido de línea
    expect(vad.talking).toBe(false);
  });
  it('hablar 3 s con huecos entre sílabas sigue contando como voz', () => {
    const vad = new CallerVad(() => undefined);
    for (let i = 0; i < 50; i++) vad.frame(120);
    let ok = true;
    for (let i = 0; i < 150; i++) {
      vad.frame(i % 6 === 0 ? 150 : 2500);
      if (i > 5 && !vad.talking) ok = false;
    }
    expect(ok).toBe(true);
  });
});

describe('isMenuQuestion', () => {
  it('preguntas del menú sí; pedidos no', () => {
    for (const t of [
      'Does it come with noodles?',
      'And does the combo come with noodles?',
      'What comes with the bento?',
      'Is the salmon fresh?',
    ])
      expect([t, isMenuQuestion(t)]).toEqual([t, true]);
    for (const t of [
      'Can I get noodles?',
      'Let me get a steak bowl.',
      'Noodles, please.',
    ])
      expect([t, isMenuQuestion(t)]).toEqual([t, false]);
  });
});

describe('Voz sin transcripción (prueba 19 dic 02:47)', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());
  it('habló y Deepgram no mandó nada: pide que lo repita; si llega texto, no', async () => {
    const said: string[] = [];
    const ref: { s?: CallSession } = {};
    const voice = { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' };
    const mk = () =>
      new CallSession(
        { callControlId: 'v3:u', from: '+1', to: '+2' },
        {
          commands: {
            answer: () => Promise.resolve(),
            speak: (_id, text) => {
              said.push(text);
              setTimeout(() => ref.s?.onSpeakEnded(), 500);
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
                h.onToken('Okay.');
                return Promise.resolve<ReplyResult>({
                  spoken: 'Okay.',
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
          transferTarget: () => Promise.resolve(null),
          log: () => undefined,
          error: () => undefined,
        },
      );
    const s1 = mk();
    ref.s = s1;
    s1.onAnswered();
    await jest.advanceTimersByTimeAsync(1000);
    s1.onCallerVoice(true);
    await jest.advanceTimersByTimeAsync(1200);
    s1.onCallerVoice(false);
    await jest.advanceTimersByTimeAsync(3000);
    expect(said).toEqual(['Hi', 'Sorry, could you repeat that?']);
    s1.dispose();

    said.length = 0;
    const s2 = mk();
    ref.s = s2;
    s2.onAnswered();
    await jest.advanceTimersByTimeAsync(1000);
    s2.onCallerVoice(true);
    await jest.advanceTimersByTimeAsync(1200);
    s2.onCallerVoice(false);
    s2.onTranscript('medium please', true);
    await jest.advanceTimersByTimeAsync(3000);
    expect(said).toEqual(['Hi', 'Okay.']);
    s2.dispose();
  });
});
