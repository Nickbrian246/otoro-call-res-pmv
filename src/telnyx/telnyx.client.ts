import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import type {
  CallCommands,
  SpeakOptions,
  TranscriptionOptions,
  TransferOptions,
} from './call-commands';

/**
 * Cliente mínimo de la API de Call Control de Telnyx.
 * https://developers.telnyx.com/api-reference/call-commands
 */
@Injectable()
export class TelnyxClient implements CallCommands {
  private readonly logger = new Logger(TelnyxClient.name);
  private readonly apiKey: string;
  private readonly apiBase: string;

  constructor(config: ConfigService) {
    this.apiKey = config.get<string>('telnyx.apiKey') ?? '';
    this.apiBase = config.getOrThrow<string>('telnyx.apiBase');
    if (!this.apiKey) {
      this.logger.warn(
        'TELNYX_API_KEY no está configurada: no se podrán contestar llamadas.',
      );
    }
  }

  answer(callControlId: string, clientState?: string) {
    return this.command(callControlId, 'answer', {
      ...(clientState ? { client_state: clientState } : {}),
    });
  }

  /**
   * Contesta y manda el audio de la llamada por WebSocket a [streamUrl], en ambos sentidos
   * (G.711 µ-law a 8 kHz, el mismo formato que acepta OpenAI Realtime: sin conversiones).
   */
  answerWithStream(
    callControlId: string,
    streamUrl: string,
    clientState?: string,
  ) {
    return this.command(callControlId, 'answer', {
      ...(clientState ? { client_state: clientState } : {}),
      stream_url: streamUrl,
      stream_track: 'inbound_track',
      stream_bidirectional_mode: 'rtp',
      stream_bidirectional_codec: 'PCMU',
    });
  }

  speak(callControlId: string, text: string, options: SpeakOptions) {
    return this.command(callControlId, 'speak', {
      payload: text.slice(0, 3000),
      payload_type: 'text',
      voice: options.voice,
      language: options.language,
      ...(options.stop ? { stop: options.stop } : {}),
    });
  }

  startTranscription(callControlId: string, options: TranscriptionOptions) {
    return this.command(callControlId, 'transcription_start', {
      transcription_engine: options.engine,
      transcription_engine_config: {
        transcription_engine: options.engine,
        language: options.language,
        ...(options.model ? { transcription_model: options.model } : {}),
        // Solo Deepgram acepta estos campos (los demás motores rechazan campos desconocidos).
        ...(options.engine === 'Deepgram'
          ? {
              interim_results: options.interimResults ?? false,
              ...(options.keyterms?.length && /nova-3|flux/.test(options.model)
                ? { keyterms: options.keyterms.slice(0, 100) }
                : {}),
              ...(options.utteranceEndMs && !options.model.includes('flux')
                ? { utterance_end_ms: options.utteranceEndMs }
                : {}),
            }
          : {}),
      },
      transcription_tracks: 'inbound',
    });
  }

  stopTranscription(callControlId: string) {
    return this.command(callControlId, 'transcription_stop', {});
  }

  transfer(callControlId: string, options: TransferOptions) {
    return this.command(callControlId, 'transfer', {
      to: options.to,
      ...(options.from ? { from: options.from } : {}),
      timeout_secs: options.timeoutSecs ?? 30,
      ...(options.targetLegClientState
        ? { target_leg_client_state: options.targetLegClientState }
        : {}),
    });
  }

  hangup(callControlId: string) {
    return this.command(callControlId, 'hangup', {});
  }

  private async command(
    callControlId: string,
    action: string,
    body: Record<string, unknown>,
  ): Promise<void> {
    const url = `${this.apiBase}/calls/${encodeURIComponent(callControlId)}/actions/${action}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      // command_id evita que Telnyx ejecute dos veces el mismo comando si reintentamos.
      body: JSON.stringify({ ...body, command_id: randomUUID() }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 500);
      throw new Error(`Telnyx ${action} → HTTP ${response.status} ${detail}`);
    }
  }
}
