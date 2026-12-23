import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import type {
  CallCommands,
  SpeakOptions,
  TranscriptionOptions,
  TransferOptions,
} from './call-commands';

/** Reenvío de un número de Telnyx (ver setForwarding). */
export interface NumberForwarding {
  phoneNumber: string;
  enabled: boolean;
  forwardsTo: string;
  type: 'always' | 'on-failure' | '';
}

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
  /**
   * Contesta y manda una COPIA del audio del cliente (solo entrada) por WebSocket a [streamUrl], para detectar
   * si está hablando (ver voice/vad.ts). No es bidireccional: la voz de la IA sigue saliendo por speak.
   */
  answerWithListenStream(
    callControlId: string,
    streamUrl: string,
    clientState?: string,
  ) {
    return this.command(callControlId, 'answer', {
      ...(clientState ? { client_state: clientState } : {}),
      stream_url: streamUrl,
      stream_track: 'inbound_track',
    });
  }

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

  /**
   * Supresión de ruido solo en el audio que entra del cliente (no la voz de la IA). Se cobra por pierna por
   * minuto: Krisp ~$0.005/min. https://developers.telnyx.com/api-reference/call-commands/noise-suppression-start
   */
  startSuppression(
    callControlId: string,
    engine: string,
    config?: Record<string, unknown>,
  ) {
    return this.command(callControlId, 'suppression_start', {
      direction: 'inbound',
      noise_suppression_engine: engine,
      // Krisp: model, suppression_level (0-100). AiCoustics: family (quail/sparrow), size, enhancement_level
      // (0-1), voice_gain. DeepFilterNet: attenuation_limit (0-100), mode.
      ...(config && Object.keys(config).length
        ? { noise_suppression_engine_config: config }
        : {}),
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
      ...(options.answeringMachineDetection
        ? { answering_machine_detection: options.answeringMachineDetection }
        : {}),
    });
  }

  hangup(callControlId: string) {
    return this.command(callControlId, 'hangup', {});
  }

  /**
   * Graba la llamada: mp3, dos canales (canal A = cliente, la primera pierna; canal B = la IA) y sin beep.
   * https://developers.telnyx.com/api-reference/call-commands/recording-start
   */
  startRecording(callControlId: string) {
    return this.command(callControlId, 'record_start', {
      format: 'mp3',
      channels: 'dual',
      play_beep: false,
    });
  }

  /** https://developers.telnyx.com/api-reference/call-commands/recording-stop */
  stopRecording(callControlId: string) {
    return this.command(callControlId, 'record_stop', {});
  }

  // ───────── Reenvío del número (botón de emergencia de Staff Manager) ─────────

  /** Reenvío actual de un número de Telnyx. */
  async getForwarding(phoneNumber: string): Promise<NumberForwarding> {
    const id = await this.numberId(phoneNumber);
    const data = (await this.api('GET', `/phone_numbers/${id}/voice`)) as {
      call_forwarding?: {
        call_forwarding_enabled?: boolean;
        forwards_to?: string;
        forwarding_type?: string;
      };
    };
    const cf = data.call_forwarding ?? {};
    const type = (cf.forwarding_type ?? '').replace('_', '-');
    return {
      phoneNumber,
      enabled: !!cf.call_forwarding_enabled && !!cf.forwards_to,
      forwardsTo: cf.forwards_to ?? '',
      type:
        type === 'always'
          ? 'always'
          : type === 'on-failure'
            ? 'on-failure'
            : '',
    };
  }

  /**
   * Cambia el reenvío de un número: "always" (todo al gerente, la IA no recibe nada), "on-failure"
   * (solo si nuestro servidor no acepta la llamada) o null (sin reenvío).
   */
  async setForwarding(
    phoneNumber: string,
    type: 'always' | 'on-failure' | null,
    to: string,
  ): Promise<NumberForwarding> {
    const id = await this.numberId(phoneNumber);
    const body = (t: string) => ({
      call_forwarding: type
        ? { call_forwarding_enabled: true, forwards_to: to, forwarding_type: t }
        : { call_forwarding_enabled: false },
    });
    try {
      await this.api('PATCH', `/phone_numbers/${id}/voice`, body(type ?? ''));
    } catch (error) {
      // La documentación de Telnyx escribe el tipo de las dos formas.
      if (type !== 'on-failure') throw error;
      await this.api('PATCH', `/phone_numbers/${id}/voice`, body('on_failure'));
    }
    return this.getForwarding(phoneNumber);
  }

  private async numberId(phoneNumber: string): Promise<string> {
    const list = (await this.api(
      'GET',
      `/phone_numbers?filter[phone_number]=${encodeURIComponent(phoneNumber)}`,
    )) as { id: string }[];
    const id = list[0]?.id;
    if (!id) throw new Error(`El número ${phoneNumber} no está en Telnyx`);
    return id;
  }

  private async api(method: string, path: string, body?: object) {
    const response = await fetch(`${this.apiBase}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 500);
      throw new Error(
        `Telnyx ${method} ${path} → HTTP ${response.status} ${detail}`,
      );
    }
    return ((await response.json()) as { data?: unknown }).data;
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
