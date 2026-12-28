/**
 * Silero VAD (v5, ONNX, MIT, github.com/snakers4/silero-vad): una red chica que dice si un trozo de audio es voz
 * humana. Va junto con el volumen de vad.ts: un tono fijo (el pitido electrónico de 1,950 Hz de Leeds, 27 dic.
 * 4:28 PM) tiene volumen pero no es voz, y con solo volumen la IA se quedó 10 s esperando a que "se callara".
 *
 * La sesión ONNX se carga una vez por proceso; el estado de la red (state [2,1,128] y los 32 samples de
 * contexto) es de cada llamada (SileroStream). Si el modelo no carga o falla, vad.ts sigue solo con volumen.
 */
import * as path from 'path';
import type * as OrtModule from 'onnxruntime-node';

/** Probabilidad mínima de Silero para que un tramo cuente como voz. */
export const SILERO_THRESHOLD = (() => {
  const n = Number(process.env.SILERO_THRESHOLD ?? 0.5);
  return Number.isFinite(n) && n > 0 && n < 1 ? n : 0.5;
})();
/** A 8 kHz Silero v5 recibe bloques de 256 samples (32 ms) con 32 samples de contexto delante. */
export const SILERO_CHUNK = 256;
export const SILERO_CONTEXT = 32;
export const SILERO_SR = 8000;

export const SILERO_MODEL_PATH =
  process.env.SILERO_MODEL_PATH ??
  path.join(__dirname, '..', '..', 'assets', 'silero_vad.onnx');

/** VAD_SILERO=off lo apaga (queda solo el volumen, como antes). */
export function sileroEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (env.VAD_SILERO ?? '').trim().toLowerCase() !== 'off';
}

type Ort = typeof OrtModule;
type Session = OrtModule.InferenceSession;

let loading: Promise<{ ort: Ort; session: Session }> | undefined;

/** Carga el modelo una sola vez (las llamadas siguientes reusan la misma sesión). */
export function loadSilero(
  modelPath = SILERO_MODEL_PATH,
): Promise<{ ort: Ort; session: Session }> {
  loading ??= (async () => {
    // require aquí: si la librería nativa no carga (otra plataforma), el error queda en la promesa y la
    // llamada sigue con volumen.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ort = require('onnxruntime-node') as Ort;
    const session = await ort.InferenceSession.create(modelPath, {
      // Un hilo por inferencia: con 30 llamadas a la vez, más hilos solo pelean por los 2 núcleos.
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
      executionMode: 'sequential',
      graphOptimizationLevel: 'all',
    });
    return { ort, session };
  })();
  // Si falla, el siguiente intento vuelve a probar (p. ej. tras un error pasajero al leer el archivo).
  loading.catch(() => (loading = undefined));
  return loading;
}

/** Para pruebas: olvida la sesión cargada. */
export function resetSileroForTests(): void {
  loading = undefined;
}

/**
 * Silero de una llamada: recibe PCM de 16 bits (en frames de 20 ms), lo junta en bloques de 256, y deja en
 * `probability` la última probabilidad de voz. Las inferencias van en orden (el estado depende de la anterior).
 */
export class SileroStream {
  private state: Float32Array = new Float32Array(2 * 1 * 128);
  private context: Float32Array = new Float32Array(SILERO_CONTEXT);
  private pending: number[] = [];
  private chain: Promise<void> = Promise.resolve();
  private session?: Session;
  private ort?: Ort;
  /** Última probabilidad de voz (0 hasta la primera inferencia). */
  probability = 0;
  /** Listo para usarse (modelo cargado y sin fallas). */
  ready = false;
  /** Falló: desde aquí la llamada sigue solo con volumen. */
  failed = false;
  /** Inferencias hechas y tiempo total (para medir). */
  runs = 0;
  totalMs = 0;

  constructor(
    private readonly hooks: {
      onReady?: () => void;
      onError?: (message: string) => void;
    } = {},
    loader: () => Promise<{ ort: Ort; session: Session }> = loadSilero,
  ) {
    loader().then(
      ({ ort, session }) => {
        if (this.failed) return;
        this.ort = ort;
        this.session = session;
        this.ready = true;
        this.hooks.onReady?.();
      },
      (e: Error) => this.fail(e),
    );
  }

  private fail(e: Error): void {
    if (this.failed) return;
    this.failed = true;
    this.ready = false;
    this.pending = [];
    this.hooks.onError?.(e?.message ?? String(e));
  }

  /** PCM lineal de 16 bits (cualquier largo). */
  push(samples: Int16Array): void {
    if (!this.ready || this.failed) return;
    for (let i = 0; i < samples.length; i++)
      this.pending.push(samples[i] / 32768);
    while (this.pending.length >= SILERO_CHUNK) {
      const chunk = Float32Array.from(this.pending.splice(0, SILERO_CHUNK));
      this.chain = this.chain.then(() => this.run(chunk));
    }
  }

  /** Espera a que terminen las inferencias en cola (pruebas). */
  flush(): Promise<void> {
    return this.chain;
  }

  private async run(chunk: Float32Array): Promise<void> {
    if (this.failed || !this.session) return;
    const input = new Float32Array(SILERO_CONTEXT + SILERO_CHUNK);
    input.set(this.context, 0);
    input.set(chunk, SILERO_CONTEXT);
    const ort = this.ort!;
    const t0 = performance.now();
    try {
      const out = await this.session.run({
        input: new ort.Tensor('float32', input, [1, input.length]),
        state: new ort.Tensor('float32', this.state, [2, 1, 128]),
        sr: new ort.Tensor(
          'int64',
          BigInt64Array.from([BigInt(SILERO_SR)]),
          [],
        ),
      });
      this.probability = (out.output.data as Float32Array)[0];
      this.state = Float32Array.from(out.stateN.data as Float32Array);
      this.context = input.slice(input.length - SILERO_CONTEXT);
      this.runs++;
      this.totalMs += performance.now() - t0;
    } catch (e) {
      this.fail(e as Error);
    }
  }
}
