/** Corte "suave": si el texto sin punto final pasa de aquí, se corta en la última coma o espacio. */
const SOFT_LIMIT = 220;

/**
 * Junta los tokens que llegan del modelo y los entrega por oraciones completas.
 * Telnyx habla cada comando speak por separado (y los encola en orden), así que mandar
 * oración por oración deja empezar a hablar sin esperar la respuesta completa.
 */
export class SentenceChunker {
  private buffer = '';

  constructor(private readonly emit: (sentence: string) => void) {}

  push(token: string): void {
    this.buffer += token;
    for (;;) {
      const match = /[.!?…](?=\s)|\n/.exec(this.buffer);
      if (match) {
        this.flushUpTo(match.index + match[0].length);
        continue;
      }
      if (this.buffer.length > SOFT_LIMIT) {
        const cut = Math.max(
          this.buffer.lastIndexOf(', ', SOFT_LIMIT),
          this.buffer.lastIndexOf(' ', SOFT_LIMIT),
        );
        this.flushUpTo(cut > 0 ? cut + 1 : SOFT_LIMIT);
        continue;
      }
      return;
    }
  }

  /** Entrega lo que quede (al terminar la respuesta). */
  end(): void {
    this.flushUpTo(this.buffer.length);
  }

  private flushUpTo(index: number): void {
    const sentence = this.buffer.slice(0, index).trim();
    this.buffer = this.buffer.slice(index);
    if (sentence) this.emit(sentence);
  }
}
