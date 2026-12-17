/** Estadísticas de audio de un sentido que Telnyx manda en call.hangup (todo viene como texto). */
export interface CallQualityLeg {
  packet_count?: string;
  skip_packet_count?: string;
  jitter_max_variance?: string;
  mos?: string;
}

/**
 * Paquetes del cliente a partir de los cuales una llamada sin ninguna transcripción se marca "sin voz":
 * ~50 paquetes por segundo, así que 500 son unos 10 s de audio que sí llegó a Telnyx.
 */
export const NO_VOICE_MIN_PACKETS = 500;

/**
 * Resumen de audio al colgar. Distingue de qué lado está el problema:
 * - pocos paquetes del cliente: no llegó su audio (su lado / su compañía);
 * - paquetes sí, transcripciones no: llegó audio sin voz (silencio, mute, desvío);
 * - muchos perdidos o MOS bajo: audio entrecortado.
 */
export function audioSummary(
  stats: { inbound?: CallQualityLeg; outbound?: CallQualityLeg } | undefined,
  transcripts: { total: number; finals: number },
  listened: boolean,
): { line: string; noVoice: boolean } {
  const n = (v?: string) => (v === undefined || v === '' ? NaN : Number(v));
  const inPk = n(stats?.inbound?.packet_count);
  const inSkip = n(stats?.inbound?.skip_packet_count);
  const outPk = n(stats?.outbound?.packet_count);
  const mos = stats?.inbound?.mos ?? '?';
  const lost =
    inPk > 0 && inSkip >= 0
      ? ` (${((inSkip / inPk) * 100).toFixed(1)} % perdidos)`
      : '';
  const line = `audio: cliente ${Number.isNaN(inPk) ? '?' : inPk} paquetes${lost}, MOS ${mos}, jitter ${stats?.inbound?.jitter_max_variance ?? '?'}; nuestro ${Number.isNaN(outPk) ? '?' : outPk} paquetes; transcripciones ${transcripts.total} (${transcripts.finals} finales)`;
  const noVoice =
    listened && transcripts.total === 0 && inPk >= NO_VOICE_MIN_PACKETS;
  return { line, noVoice };
}
