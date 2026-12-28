/**
 * @jest-environment ../test/jest-env-arrays-nativos.js
 */
import * as fs from 'fs';
import * as path from 'path';
import type { ReplyHandlers, ReplyResult, TurnKind } from '../ai/conversation';
import {
  CallSession,
  CONFIRM_LINES,
  HELD_LINE,
  HELD_REPLY_FILLER_MS,
  TRANSFER_FAILED,
  VOICE_NO_WORDS_MAX_MS,
} from './call-session';
import {
  loadSilero,
  SILERO_THRESHOLD,
  SileroStream,
  sileroEnabled,
} from './silero';
import { CallerVad, ULAW, VAD_FRAME_SAMPLES } from './vad';

/*
 * Leeds, 27 dic. 4:28 PM: un pitido electrónico de 1,950 Hz en el canal del cliente se tomó como voz; la pregunta
 * del nombre estuvo lista en ~1 s y sonó 10 s después. Aquí: Silero junto con el volumen, la red de seguridad
 * de Deepgram, el relleno con la respuesta detenida, el log de latencia nuevo, "solo preguntas" y TRANSFER_FAILED.
 *
 * Las voces de prueba son sintéticas (espeak-ng), no de clientes: test/fixtures/*.ulaw.
 */
const FIXTURES = path.join(__dirname, '..', '..', 'test', 'fixtures');
const SR = 8000;

/** PCM 16 bits → µ-law (G.711), para armar audio de prueba como el que manda Telnyx. */
function encodeUlaw(sample: number): number {
  const BIAS = 0x84;
  let s = Math.max(-32635, Math.min(32635, Math.round(sample)));
  const sign = s < 0 ? 0x80 : 0;
  if (s < 0) s = -s;
  s += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; mask >>= 1)
    exponent--;
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

function readUlaw(name: string): Int16Array {
  const b = fs.readFileSync(path.join(FIXTURES, name));
  return Int16Array.from(b, (x) => ULAW[x]);
}

/** Pitido de 1,950 Hz intermitente (encendido onS / apagado offS) sobre un ruido de línea bajo. */
function beep(seconds: number, onS = 0.8, offS = 0.3, amp = 6000): Int16Array {
  const out = new Int16Array(Math.round(seconds * SR));
  let seed = 7;
  for (let i = 0; i < out.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const noise = ((seed / 0x7fffffff) * 2 - 1) * 120;
    const t = i / SR;
    const on = t % (onS + offS) < onS;
    out[i] = Math.round(
      noise + (on ? amp * Math.sin((2 * Math.PI * 1950 * i) / SR) : 0),
    );
  }
  return out;
}

function lineNoise(seconds: number): Int16Array {
  return beep(seconds, 0, 1, 0);
}

function mix(base: Int16Array, add: Int16Array, atS: number): Int16Array {
  const out = Int16Array.from(base);
  const at = Math.round(atS * SR);
  for (let i = 0; i < add.length && at + i < out.length; i++)
    out[at + i] = Math.max(-32768, Math.min(32767, out[at + i] + add[i]));
  return out;
}

/**
 * Pasa el audio por CallerVad en frames de 20 ms (como llega de Telnyx, µ-law en base64). Con Silero espera cada
 * inferencia (en vivo tarda ~0.2 ms, menos que un frame). Devuelve los cambios de "habla" por tiempo y los ms de voz.
 */
async function runVad(
  pcm: Int16Array,
  withSilero: boolean,
): Promise<{ events: [number, boolean][]; voicedMs: number }> {
  const events: [number, boolean][] = [];
  let t = 0;
  const silero = withSilero ? new SileroStream() : undefined;
  if (silero) {
    await loadSilero();
    await new Promise((r) => setImmediate(r));
    expect(silero.ready).toBe(true);
  }
  const vad = new CallerVad((talking) => events.push([t, talking]), silero);
  let voicedMs = 0;
  const bytes = Buffer.from(Array.from(pcm, encodeUlaw));
  for (
    let i = 0;
    i + VAD_FRAME_SAMPLES <= bytes.length;
    i += VAD_FRAME_SAMPLES
  ) {
    t = (i / SR) * 1000;
    vad.feedBase64(bytes.subarray(i, i + VAD_FRAME_SAMPLES).toString('base64'));
    if (vad.talking) voicedMs += 20;
    if (silero) await silero.flush();
  }
  return { events, voicedMs };
}

describe('Silero VAD junto con el volumen (Cambio 1)', () => {
  it('está prendido salvo VAD_SILERO=off; umbral 0.5', () => {
    expect(sileroEnabled({})).toBe(true);
    expect(sileroEnabled({ VAD_SILERO: 'off' })).toBe(false);
    expect(sileroEnabled({ VAD_SILERO: 'OFF ' })).toBe(false);
    expect(SILERO_THRESHOLD).toBe(0.5);
  });

  it('pitido de 1,950 Hz intermitente (0.8 s / 0.3 s, 10 s): solo volumen es "voz"; con Silero casi 0 s', async () => {
    const tone = beep(10);
    const volume = await runVad(tone, false);
    const both = await runVad(tone, true);
    expect(volume.voicedMs).toBeGreaterThan(5_000);
    expect(both.voicedMs).toBeLessThan(300);
  });

  it('voz (sintética) sigue contando como voz con Silero', async () => {
    const voice = mix(lineNoise(6), readUlaw('voz-sintetica-8k.ulaw'), 0.3);
    const volume = await runVad(voice, false);
    const both = await runVad(voice, true);
    expect(both.voicedMs).toBeGreaterThan(2_500);
    expect(both.voicedMs).toBeGreaterThan(volume.voicedMs * 0.8);
  });

  it('si el modelo no carga: solo volumen, y se avisa el error', async () => {
    const errors: string[] = [];
    const silero = new SileroStream({ onError: (m) => errors.push(m) }, () =>
      Promise.reject(new Error('no se encontró libonnxruntime')),
    );
    await new Promise((r) => setImmediate(r));
    expect(silero.failed).toBe(true);
    expect(errors).toEqual(['no se encontró libonnxruntime']);
    const vad = new CallerVad(() => undefined, silero);
    for (let i = 0; i < 50; i++) vad.frame(120);
    for (let i = 0; i < 10; i++) vad.frame(3000);
    expect(vad.talking).toBe(true); // decide el volumen, como antes
  });

  it('rendimiento: 30 llamadas a la vez en menos que tiempo real', async () => {
    await loadSilero();
    const audio = beep(10);
    const streams = Array.from({ length: 30 }, () => new SileroStream());
    await new Promise((r) => setImmediate(r));
    const t0 = performance.now();
    // Cada 20 ms de audio, un frame para cada una de las 30 llamadas (como en vivo).
    for (
      let i = 0;
      i + VAD_FRAME_SAMPLES <= audio.length;
      i += VAD_FRAME_SAMPLES
    ) {
      const frame = audio.subarray(i, i + VAD_FRAME_SAMPLES);
      for (const s of streams) s.push(frame);
    }
    await Promise.all(streams.map((s) => s.flush()));
    const wall = performance.now() - t0;
    const runs = streams.reduce((n, s) => n + s.runs, 0);
    // Una sola llamada, inferencia por inferencia (lo que tarda cada una sin cola).
    const one = new SileroStream();
    await new Promise((r) => setImmediate(r));
    for (let i = 0; i + 256 <= audio.length; i += 256) {
      one.push(audio.subarray(i, i + 256));
      await one.flush();
    }
    const perRun = one.totalMs / one.runs;
    process.stdout.write(
      `\n[Silero] ${perRun.toFixed(3)} ms por inferencia (bloque de 32 ms); 30 llamadas × 10 s = ${runs} inferencias en ${wall.toFixed(0)} ms (${((wall / 10_000) * 100).toFixed(1)} % de un núcleo)\n`,
    );
    expect(runs).toBe(30 * Math.floor(audio.length / 256));
    expect(perRun).toBeLessThan(2);
    expect(wall).toBeLessThan(10_000); // 10 s de audio de 30 llamadas en menos de 10 s
  });
});

/** Arma una sesión con una conversación de prueba (el modelo contesta en modelMs). */
function makeSession(opts: {
  reply: string;
  modelMs?: number;
  kind?: TurnKind;
  closingStep?: 'ordering' | 'readback' | 'name' | 'done';
  hasItems?: boolean;
  tools?: string[];
}) {
  const said: [number, string][] = [];
  const logs: string[] = [];
  const ref: { s?: CallSession } = {};
  const voice = { sttLanguage: 'en', ttsLanguage: 'en-US', ttsVoice: 'v' };
  const session = new CallSession(
    { callControlId: 'v3:leeds', from: '+12055550000', to: '+2' },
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
          closingStep: opts.closingStep ?? 'ordering',
          classifyTurn: () =>
            new Promise<TurnKind>((r) =>
              setTimeout(() => r(opts.kind ?? 'none'), 300),
            ),
          reply: (_t: string, h: ReplyHandlers, signal: AbortSignal) =>
            new Promise<ReplyResult>((resolve, reject) => {
              setTimeout(() => {
                if (signal.aborted) return reject(new Error('aborted'));
                for (const tool of opts.tools ?? []) h.onTool?.(tool);
                h.onToken(opts.reply);
                h.onFlush?.();
                resolve({
                  spoken: opts.reply,
                  endCall: false,
                  transfer: false,
                });
              }, opts.modelMs ?? 1_000);
            }),
        }),
      greeting: 'Hi',
      voice: { en: voice, es: voice },
      stt: { engine: 'Deepgram', model: 'flux' },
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
  return { session, said, logs };
}

/** Reproduce los cambios de "habla" del VAD (precalculados) en el reloj falso, desde startMs. */
function replayVad(
  session: CallSession,
  events: [number, boolean][],
  startMs: number,
  untilMs: number,
) {
  // El VAD real manda "sigue hablando" cada ~200 ms mientras dura el tramo.
  let talking = false;
  let i = 0;
  const step = async () => {
    for (let t = 0; t <= untilMs; t += 20) {
      while (i < events.length && events[i][0] <= t) {
        talking = events[i][1];
        session.onCallerVoice(talking);
        i++;
      }
      if (talking && t % 200 === 0) session.onCallerVoice(true);
      await jest.advanceTimersByTimeAsync(20);
    }
  };
  void startMs;
  return step();
}

describe('Leeds 27 dic.: "Yeah" con pitido de fondo → la pregunta del nombre sale ~1.5 s después', () => {
  // Audio: 0.4 s de línea, "Yeah" a los 0.4 s y el pitido desde los 0.3 s durante 30 s (como en la grabación).
  let withSilero: [number, boolean][] = [];
  let volumeOnly: [number, boolean][] = [];
  beforeAll(async () => {
    const audio = mix(
      mix(lineNoise(31), beep(30), 0.3),
      readUlaw('yeah-sintetico-8k.ulaw'),
      0.4,
    );
    withSilero = (await runVad(audio, true)).events;
    volumeOnly = (await runVad(audio, false)).events;
  }, 60_000);
  afterEach(() => jest.useRealTimers());

  async function leeds(events: [number, boolean][]) {
    jest.useFakeTimers({ now: 0 });
    const { session, said, logs } = makeSession({
      reply: 'Can I get a name for the order?',
      kind: 'confirm',
      closingStep: 'readback',
      hasItems: true,
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000); // saludo/lectura ya sonó
    const base = Date.now();
    // "Yeah" termina a ~0.9 s del audio: llega la transcripción final.
    setTimeout(() => session.onTranscript('Yeah.', true), 900);
    await replayVad(session, events, base, 14_000);
    const yeahAt = base + 900;
    const q = said.find(([, t]) => /name for the order/.test(t));
    session.dispose();
    return { afterYeah: q ? q[0] - yeahAt : Infinity, logs, said };
  }

  it('con Silero: ~1.5 s después del "Yeah" (no 10 s)', async () => {
    const { afterYeah, logs } = await leeds(withSilero);
    process.stdout.write(
      `\n[Leeds simulada] con Silero: pregunta del nombre ${afterYeah} ms después del "Yeah"\n`,
    );
    expect(afterYeah).toBeLessThan(2_500);
    const lat = logs.find((l) => l.includes('latencia:'))!;
    expect(lat).toMatch(
      /latencia: espera \d+ ms \+ modelo \d+ ms \+ retenida \d+ ms \((silencio antes de pregunta|ninguno)\) hasta mandar la voz/,
    );
  });

  it('solo volumen (como estaba) + red de seguridad: sale a los ~5 s del último sonido con palabras, no a los 10+', async () => {
    const { afterYeah, logs } = await leeds(volumeOnly);
    process.stdout.write(
      `[Leeds simulada] solo volumen + red de seguridad: ${afterYeah} ms después del "Yeah"\n`,
    );
    expect(afterYeah).toBeGreaterThan(VOICE_NO_WORDS_MAX_MS - 500);
    expect(afterYeah).toBeLessThan(VOICE_NO_WORDS_MAX_MS + 1_500);
    expect(
      logs.filter((l) =>
        /s de sonido sin palabras de Deepgram: no se toma como voz/.test(l),
      ),
    ).toHaveLength(1);
    expect(logs.find((l) => l.includes('latencia:'))).toMatch(
      /retenida \d+ ms \(red de seguridad\)/,
    );
  });
});

describe('Red de seguridad con Deepgram (Cambio 2)', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());

  it('voz del audio sin ninguna palabra por más de 5 s ya no detiene la respuesta', async () => {
    const { session, said, logs } = makeSession({
      reply: 'Would you like rice with that?',
      kind: 'order',
      modelMs: 500,
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('a chicken bowl', true);
    const t0 = Date.now();
    // Ruido que el audio toma como voz, sin palabras: heartbeats cada 200 ms durante 12 s.
    for (let i = 0; i < 60; i++) {
      session.onCallerVoice(true);
      await jest.advanceTimersByTimeAsync(200);
    }
    const q = said.find(([, t]) => /rice/.test(t));
    expect(q).toBeDefined();
    const at = q![0] - t0;
    expect(at).toBeGreaterThan(VOICE_NO_WORDS_MAX_MS - 200);
    expect(at).toBeLessThan(VOICE_NO_WORDS_MAX_MS + 1_200);
    expect(
      logs.filter((l) => l.includes('sonido sin palabras de Deepgram')),
    ).toHaveLength(1);
    session.dispose();
  });

  it('voz con palabras (parciales de Deepgram) sí sigue deteniendo la respuesta', async () => {
    const { session, said } = makeSession({
      reply: 'Would you like rice with that?',
      kind: 'order',
      modelMs: 500,
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('a chicken bowl', true);
    for (let i = 0; i < 40; i++) {
      session.onCallerVoice(true);
      // Una palabra cada segundo (parcial): habla de verdad.
      if (i % 5 === 0 && i > 0) session.onTranscript('and', false);
      await jest.advanceTimersByTimeAsync(200);
    }
    // 8 s hablando con palabras: no se le pregunta encima.
    expect(said.find(([, t]) => /rice/.test(t))).toBeUndefined();
    session.dispose();
  });
});

describe('Relleno cuando la respuesta está lista pero detenida (Cambio 3)', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());

  /** Sonidos cortos del cliente cada gapMs (no deja cumplir los 1.5 s de silencio antes de la pregunta). */
  async function bursts(session: CallSession, gapMs: number, totalMs: number) {
    for (let t = 0; t < totalMs; t += gapMs) {
      session.onCallerVoice(true);
      await jest.advanceTimersByTimeAsync(100);
      session.onCallerVoice(false);
      await jest.advanceTimersByTimeAsync(gapMs - 100);
    }
  }

  it('turno confirm: a los 2 s suena "Great, just one more thing." y la pregunta va después, sin su "Great,"', async () => {
    const { session, said, logs } = makeSession({
      reply: 'Great, can I get a name for the order?',
      kind: 'confirm',
      closingStep: 'readback',
      hasItems: true,
      modelMs: 600,
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('Yeah.', true);
    // El cliente hace ruiditos cada 1.3 s (más de 1 s entre uno y otro, menos de 1.5 s): la pregunta espera.
    await jest.advanceTimersByTimeAsync(1_000);
    await bursts(session, 1_300, 6_500);
    await jest.advanceTimersByTimeAsync(4_000);
    const lines = said.map(([, t]) => t);
    const filler = lines.indexOf(CONFIRM_LINES.name.en);
    const question = lines.findIndex((t) => /name for the order/.test(t));
    expect(filler).toBeGreaterThan(0);
    expect(question).toBeGreaterThan(filler);
    // Ya sonó "Great, just one more thing.": la pregunta va sin su "Great," (como con los otros rellenos).
    expect(lines[question]).toBe('Can I get a name for the order?');
    expect(lines.filter((t) => t === CONFIRM_LINES.name.en)).toHaveLength(1);
    expect(logs.some((l) => l.includes('respuesta lista pero detenida'))).toBe(
      true,
    );
    session.dispose();
  });

  it('pidiendo el nombre: "Great, placing your order now."; otro turno: "One moment, please."', async () => {
    for (const [closingStep, kind, line] of [
      ['name', 'none', CONFIRM_LINES.placing.en],
      ['ordering', 'question', HELD_LINE.en],
    ] as const) {
      const { session, said } = makeSession({
        reply: 'Is that under Mike?',
        kind,
        closingStep,
        hasItems: true,
        modelMs: 600,
      });
      session.onAnswered();
      await jest.advanceTimersByTimeAsync(2_000);
      session.onTranscript('Mike.', true);
      await jest.advanceTimersByTimeAsync(1_000);
      await bursts(session, 1_300, 6_500);
      expect(said.map(([, t]) => t)).toContain(line);
      session.dispose();
    }
  });

  it('no suena si el cliente habló en el último segundo (ruiditos cada 0.6 s)', async () => {
    const { session, said } = makeSession({
      reply: 'Can I get a name for the order?',
      kind: 'confirm',
      closingStep: 'readback',
      hasItems: true,
      modelMs: 600,
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('Yeah.', true);
    await jest.advanceTimersByTimeAsync(1_000);
    await bursts(session, 600, 4_800);
    const lines = said.map(([, t]) => t);
    expect(lines).not.toContain(CONFIRM_LINES.name.en);
    expect(lines.find((t) => /name for the order/.test(t))).toBeUndefined();
    expect(HELD_REPLY_FILLER_MS).toBe(2_000);
    session.dispose();
  });
});

describe('Log de latencia separado (Cambio 4)', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());

  it('sin espera: modelo ≈ lo que tardó el modelo, retenida 0 (ninguno)', async () => {
    const { session, logs } = makeSession({
      reply: 'Perfect, anything else?',
      kind: 'order',
      modelMs: 1_200,
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('a chicken bowl', true);
    await jest.advanceTimersByTimeAsync(4_000);
    const m =
      /latencia: espera (\d+) ms \+ modelo (\d+) ms \+ retenida (\d+) ms \((.+)\) hasta mandar la voz/.exec(
        logs.find((l) => l.includes('latencia:'))!,
      )!;
    expect(Number(m[1])).toBeGreaterThanOrEqual(300); // replyDelayMs
    expect(Number(m[2])).toBe(1_200);
    expect(Number(m[3])).toBe(0);
    expect(m[4]).toBe('ninguno');
    session.dispose();
  });

  it('pregunta tras hablar: retenida (silencio antes de pregunta)', async () => {
    const { session, logs } = makeSession({
      reply: 'Would you like rice?',
      kind: 'order',
      modelMs: 200,
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('a chicken bowl', true);
    await jest.advanceTimersByTimeAsync(4_000);
    const m = /modelo (\d+) ms \+ retenida (\d+) ms \((.+)\)/.exec(
      logs.find((l) => l.includes('latencia:'))!,
    )!;
    expect(Number(m[1])).toBe(200);
    // 1.5 s de silencio desde la palabra: 300 de espera + 200 del modelo ya pasaron → ~1000 retenida.
    expect(Number(m[2])).toBeGreaterThanOrEqual(900);
    expect(Number(m[2])).toBeLessThanOrEqual(1_100);
    expect(m[3]).toBe('silencio antes de pregunta');
    session.dispose();
  });
});

describe('Solo preguntas no cuenta para "volvió a marcar" (Cambio 5): la sesión', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());

  it('preguntó el horario y colgó: questionsOnly', async () => {
    const { session } = makeSession({
      reply: "We're open until 9 tonight.",
      kind: 'question',
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('What time do you close?', true);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(session.questionsOnly).toBe(true);
    session.dispose();
  });

  it('se agregó un platillo (set_order_item): no es solo preguntas', async () => {
    const { session } = makeSession({
      reply: 'Perfect, anything else?',
      kind: 'question',
      tools: ['set_order_item'],
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('Do you have a chicken bowl? I want one.', true);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(session.questionsOnly).toBe(false);
    session.dispose();
  });

  it('un turno de pedido (clasificador order) sin platillo: no es solo preguntas', async () => {
    const { session } = makeSession({
      reply: 'Sure, what would you like?',
      kind: 'order',
    });
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    session.onTranscript('I want the hibachi thing', true);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(session.questionsOnly).toBe(false);
    session.dispose();
  });
});

describe('Gerente no contesta (Cambio 6)', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());

  it('frase nueva en inglés y español (de usted), log nuevo y sigue escuchando', async () => {
    expect(TRANSFER_FAILED.en).toBe(
      "It looks like our manager couldn't get to the phone in time, but I'd be happy to take your order if you'd like.",
    );
    expect(TRANSFER_FAILED.es).toBe(
      'Parece que nuestro gerente no alcanzó a contestar a tiempo, pero con gusto le tomo su pedido si gusta.',
    );
    const { session, said, logs } = makeSession({
      reply: 'One moment, I will connect you with a manager.',
    });
    // Sin gerente configurado: el intento falla y se dice la frase.
    session.onAnswered();
    await jest.advanceTimersByTimeAsync(2_000);
    (session as unknown as { transferring: boolean }).transferring = true;
    session.onTransferFailed('no contestó (timeout)');
    await jest.advanceTimersByTimeAsync(1_000);
    expect(said.at(-1)?.[1]).toBe(TRANSFER_FAILED.en);
    expect(logs).toContain(
      '[v3:leeds] el gerente no contestó (timeout): se ofrece tomar el pedido',
    );
    session.dispose();
  });
});
