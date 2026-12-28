/**
 * Detección de voz del cliente sobre el audio en vivo (no sobre la transcripción).
 *
 * Deepgram solo transcribe palabras: una vocal alargada ("I wanna order the… aaa… chicken") o un "mmm" para
 * él es silencio, y a los ~0.7 s cierra la frase aunque el cliente siga vocalizando (prueba del 19 dic, 02:08).
 * Aquí se mide la energía del audio cada 20 ms: mientras haya voz, la IA no habla (ver CallSession.onCallerVoice).
 *
 * El audio llega de Telnyx como G.711 µ-law a 8 kHz, en base64. Nada se guarda: cada trozo se mide y se tira.
 *
 * Además del volumen, Silero (silero.ts) dice si el sonido es voz humana: un frame cuenta como voz solo si pasa
 * el umbral de volumen Y la última probabilidad de Silero es mayor que SILERO_THRESHOLD. Un tono fijo (pitido de
 * 1,950 Hz en Leeds, 27 dic. 4:28 PM) tiene volumen pero no es voz. Si Silero no está listo o falla, solo volumen.
 */
import { SILERO_THRESHOLD, type SileroStream } from './silero';

/** µ-law → PCM lineal de 16 bits (tabla). */
export const ULAW = (() => {
  const t = new Int16Array(256);
  for (let i = 0; i < 256; i++) {
    const u = ~i & 0xff;
    const sign = u & 0x80;
    const exponent = (u >> 4) & 0x07;
    const mantissa = u & 0x0f;
    let s = ((mantissa << 3) + 0x84) << exponent;
    s -= 0x84;
    t[i] = sign ? -s : s;
  }
  return t;
})();

/** 20 ms a 8 kHz. */
export const VAD_FRAME_SAMPLES = 160;
/** Energía mínima (RMS, PCM 16 bits) para contar como voz, pase lo que pase con el ruido de fondo. */
export const VAD_MIN_RMS = 350;
/** La voz debe estar este múltiplo por encima del ruido de fondo medido. */
export const VAD_NOISE_FACTOR = 3;
/** Tramos de 20 ms seguidos con energía para decir "empezó a hablar" (60 ms: no un clic). */
export const VAD_START_FRAMES = 3;
/** Silencio para decir "ya se calló" (las pausas entre palabras son más cortas que esto). */
export const VAD_HANGOVER_MS = 450;
/** Mientras habla, se avisa cada tanto que sigue hablando (para que lo que espera siga esperando). */
export const VAD_HEARTBEAT_MS = 200;

export function frameRms(samples: Int16Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / Math.max(1, samples.length));
}

/** Ventana para medir el ruido de fondo: el 10 % más bajo de los últimos 3 s (las pausas entre sílabas). */
export const VAD_NOISE_WINDOW_FRAMES = 150;

export class CallerVad {
  private buf: number[] = [];
  private noise = 200;
  private recent: number[] = [];
  private loud = 0;
  private active = false;
  private quietMs = 0;
  private sinceBeat = 0;

  constructor(
    private readonly onChange: (talking: boolean) => void,
    /** Silero de esta llamada (opcional): sin él, o mientras no esté listo, solo cuenta el volumen. */
    private readonly silero?: SileroStream,
  ) {}

  /** ¿Silero deja pasar este frame como voz? (sin Silero listo, siempre sí: decide el volumen). */
  private speechLike(): boolean {
    const s = this.silero;
    if (!s || !s.ready || s.failed) return true;
    return s.probability > SILERO_THRESHOLD;
  }

  get talking(): boolean {
    return this.active;
  }

  /** Un "media" de Telnyx: payload µ-law en base64. */
  feedBase64(payload: string): void {
    const bytes = Buffer.from(payload, 'base64');
    for (const b of bytes) this.buf.push(ULAW[b]);
    while (this.buf.length >= VAD_FRAME_SAMPLES) {
      const frame = Int16Array.from(this.buf.splice(0, VAD_FRAME_SAMPLES));
      this.silero?.push(frame);
      this.frame(frameRms(frame));
    }
  }

  /** Un tramo de 20 ms ya medido (expuesto para pruebas). */
  frame(rms: number): void {
    const threshold = Math.max(VAD_MIN_RMS, this.noise * VAD_NOISE_FACTOR);
    const voiced = rms > threshold && this.speechLike();
    // Ruido de fondo = el 10 % más bajo de los últimos 3 s, siempre (con o sin voz). Al hablar hay huecos entre
    // sílabas, así que el fondo no sube; un ruido parejo (TV, ventilador, la línea sin Krisp) sí se vuelve fondo
    // en ~3 s. Antes el fondo casi no se aprendía con "voz" y un ruido de la línea dejaba a la IA callada
    // (prueba del 19 dic, 02:31: 20 s de silencio).
    this.recent.push(rms);
    if (this.recent.length > VAD_NOISE_WINDOW_FRAMES) this.recent.shift();
    if (this.recent.length >= 25) {
      const sorted = [...this.recent].sort((a, b) => a - b);
      this.noise = Math.max(50, sorted[Math.floor(sorted.length * 0.1)]);
    }
    if (voiced) {
      this.loud++;
      this.quietMs = 0;
      if (!this.active && this.loud >= VAD_START_FRAMES) {
        this.active = true;
        this.sinceBeat = 0;
        this.onChange(true);
      }
    } else {
      this.loud = 0;
      if (this.active) {
        this.quietMs += 20;
        if (this.quietMs >= VAD_HANGOVER_MS) {
          this.active = false;
          this.onChange(false);
        }
      }
    }
    if (this.active) {
      this.sinceBeat += 20;
      if (this.sinceBeat >= VAD_HEARTBEAT_MS) {
        this.sinceBeat = 0;
        this.onChange(true);
      }
    }
  }
}

/**
 * ¿Esta llamada usa la detección de voz por audio?
 * - CALL_VAD=all: todas.
 * - CALL_VAD_CALLERS="+52…": solo esos números (prueba).
 */
export function vadFor(
  from: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if ((env.CALL_VAD ?? '').trim() === 'all') return true;
  const caller = from.replace(/[^\d+]/g, '');
  return (
    !!caller &&
    (env.CALL_VAD_CALLERS ?? '')
      .split(',')
      .map((n) => n.replace(/[^\d+]/g, ''))
      .includes(caller)
  );
}
