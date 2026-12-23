export interface SpeakOptions {
  voice: string;
  language: string;
  /** "all" corta lo que se esté diciendo y vacía la cola antes de hablar. */
  stop?: 'current' | 'all';
}

export interface TranscriptionOptions {
  engine: string;
  model: string;
  language: string;
  /** Silencio (ms) que cierra una frase del cliente (Deepgram). */
  utteranceEndMs?: number;
  /** Manda también resultados parciales (para cortar la voz en cuanto el cliente habla). */
  interimResults?: boolean;
  /** Palabras que el reconocimiento debe favorecer (Deepgram nova-3/flux, máx. 100). */
  keyterms?: string[];
}

export interface TransferOptions {
  to: string;
  from?: string;
  timeoutSecs?: number;
  /** Estado que Telnyx regresa en los webhooks de la pierna nueva (la del gerente). */
  targetLegClientState?: string;
  /** Detección de contestadora en la pierna del gerente (call.machine.detection.ended). */
  answeringMachineDetection?: 'detect' | 'premium';
}

/** Comandos de Call Control que usamos. Una interfaz para poder simularla en pruebas. */
export interface CallCommands {
  answer(callControlId: string, clientState?: string): Promise<void>;
  speak(
    callControlId: string,
    text: string,
    options: SpeakOptions,
  ): Promise<void>;
  startTranscription(
    callControlId: string,
    options: TranscriptionOptions,
  ): Promise<void>;
  stopTranscription(callControlId: string): Promise<void>;
  transfer(callControlId: string, options: TransferOptions): Promise<void>;
  hangup(callControlId: string): Promise<void>;
  /**
   * Supresión de ruido en el audio del cliente (inbound), antes de transcribirlo (opcional: las pruebas
   * pueden no simularla). engine: Krisp, AiCoustics, DeepFilterNet o Denoiser.
   */
  startSuppression?(
    callControlId: string,
    engine: string,
    config?: Record<string, unknown>,
  ): Promise<void>;
  /** Grabación temporal (opcional: las pruebas pueden no simularla). */
  startRecording?(callControlId: string): Promise<void>;
  stopRecording?(callControlId: string): Promise<void>;
}
