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
}

export interface TransferOptions {
  to: string;
  from?: string;
  timeoutSecs?: number;
  /** Estado que Telnyx regresa en los webhooks de la pierna nueva (la del gerente). */
  targetLegClientState?: string;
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
}
