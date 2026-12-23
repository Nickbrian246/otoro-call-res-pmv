export interface VoiceLanguageConfig {
  /** Idioma para reconocimiento de voz (STT), p. ej. "en" o "es". */
  sttLanguage: string;
  /** Idioma que se manda a Telnyx en speak, p. ej. "en-US". */
  ttsLanguage: string;
  /** Voz de Telnyx en formato <Proveedor>.<Modelo>.<Voz>, p. ej. "AWS.Polly.Joanna-Neural". */
  ttsVoice: string;
}

export interface AppConfig {
  port: number;
  isProduction: boolean;
  openai: { apiKey: string; model: string };
  telnyx: {
    apiKey: string;
    /** Base de la API (solo se cambia para pruebas locales). */
    apiBase: string;
    /** Llave pública (base64) con la que Telnyx firma sus webhooks. */
    publicKey: string;
    validateSignature: boolean;
    sttEngine: string;
    sttModel: string;
    sttUtteranceEndMs: number;
  };
  voice: { en: VoiceLanguageConfig; es: VoiceLanguageConfig };
  /** Llave de Staff Manager para /admin/*, /managers, /orders y /customers (de servidor a servidor). */
  adminApiKey: string;
  /** Ancho del ticket en caracteres: 32 (papel de 58 mm) o 42/48 (80 mm). */
  printTicketWidth: number;
  /** Nombre de la primera sucursal, solo cuando la base está vacía. Luego cada sucursal tiene su nombre. */
  restaurantName: string;
  /** Marca que la IA dice antes de la sucursal (RESTAURANT_BRAND). */
  restaurantBrand: string;
  /** "classic" (Deepgram + modelo de texto + speak) o "realtime" (OpenAI Realtime por WebSocket). VOICE_ENGINE. */
  voiceEngine: 'classic' | 'realtime';
  /** Números de prueba que usan el modo por partes aunque VOICE_ENGINE sea realtime. CLASSIC_TEST_CALLERS. */
  classicTestCallers: string[];
  realtime: {
    /** URL pública wss del stream de audio (CloudFront → nginx → 3200). REALTIME_STREAM_URL. */
    streamUrl: string;
    /** Modelo de voz a voz. REALTIME_MODEL. */
    model: string;
    /** Voz de OpenAI. REALTIME_VOICE. */
    voice: string;
    /** Razonamiento del modelo de voz. REALTIME_REASONING. */
    reasoningEffort: string;
    /** Velocidad de la voz. REALTIME_SPEED. */
    speed: number;
  };
  /** Tiempo estimado para recoger que dice la IA, en inglés ("15 to 20 minutes"). Vacío = no lo da (CALL_PICKUP_WAIT). */
  callPickupWait: string;
  /** Silencio del cliente (ms) antes de la pregunta final "Anything else?" (CALL_SILENCE_MS). */
  callSilenceMs: number;
  /** Pausa tras "Perfect." antes de "Anything else?" (CALL_PAUSE_MS). */
  callPauseMs: number;
  /** Silencio (ms) que se espera, juntando lo dicho, antes de contestar (CALL_REPLY_DELAY_MS). */
  callReplyDelayMs: number;
  /**
   * Detección de contestadora en la pierna del gerente (TRANSFER_AMD): detect ($0.002/llamada), premium
   * ($0.0065) o disabled. Si contesta una contestadora, se cuelga esa pierna y la IA retoma la llamada.
   */
  transferAmd: 'detect' | 'premium' | 'disabled';
  /** Grabación temporal de llamadas. */
  callRecording: {
    /** Se graba solo antes de esta fecha ISO con zona horaria; vacía, inválida o vencida = no (CALL_RECORDING_UNTIL). */
    until: string;
    /** Aviso que se dice al inicio de la llamada mientras se graba; vacío = ninguno (CALL_RECORDING_NOTICE). */
    notice: string;
  };
  db: {
    host: string;
    port: number;
    user: string;
    password: string;
    name: string;
    /** Conexión cifrada (RDS la exige). */
    ssl: boolean;
  };
}

export default (): AppConfig => {
  const env = process.env;
  return {
    port: Number(env.PORT ?? 3000),
    isProduction: env.NODE_ENV === 'production',
    openai: {
      apiKey: env.OPENAI_API_KEY ?? '',
      model: env.OPENAI_MODEL || 'gpt-6-luna',
    },
    telnyx: {
      apiKey: env.TELNYX_API_KEY ?? '',
      apiBase: (env.TELNYX_API_BASE || 'https://api.telnyx.com/v2').replace(
        /\/+$/,
        '',
      ),
      publicKey: env.TELNYX_PUBLIC_KEY ?? '',
      validateSignature: env.TELNYX_VALIDATE_SIGNATURE === 'true',
      sttEngine: env.TELNYX_STT_ENGINE || 'Deepgram',
      // nova-3 por defecto. Flux se probó (TELNYX_STT_MODEL=deepgram/flux) sin diferencia notable.
      sttModel: env.TELNYX_STT_MODEL ?? 'deepgram/nova-3',
      /** Silencio (ms) que da por terminada una frase del cliente. Menos = responde antes. */
      sttUtteranceEndMs: Math.min(
        5000,
        Math.max(300, Number(env.TELNYX_STT_UTTERANCE_END_MS) || 700),
      ),
    },
    voice: {
      en: {
        sttLanguage: env.VOICE_STT_LANGUAGE || 'en',
        ttsLanguage: env.VOICE_TTS_LANGUAGE || 'en-US',
        ttsVoice: env.VOICE_TTS_VOICE || 'AWS.Polly.Joanna-Neural',
      },
      es: {
        sttLanguage: env.VOICE_STT_LANGUAGE_ES || 'es',
        ttsLanguage: env.VOICE_TTS_LANGUAGE_ES || 'es-US',
        ttsVoice: env.VOICE_TTS_VOICE_ES || 'AWS.Polly.Lupe-Neural',
      },
    },
    adminApiKey: env.ADMIN_API_KEY ?? '',
    printTicketWidth: Math.min(
      64,
      Math.max(24, Number(env.PRINT_TICKET_WIDTH) || 32),
    ),
    restaurantName: env.RESTAURANT_NAME || 'Otoro Hibachi Leeds',
    restaurantBrand: env.RESTAURANT_BRAND ?? 'Otoro Hibachi',
    voiceEngine: env.VOICE_ENGINE === 'realtime' ? 'realtime' : 'classic',
    /**
     * Números (de quien llama, formato +1…) que usan el modo por partes (Deepgram + modelo de texto + voz)
     * aunque VOICE_ENGINE sea realtime: para comparar los dos con llamadas de prueba sin tocar a los clientes.
     * CLASSIC_TEST_CALLERS, separados por comas.
     */
    classicTestCallers: (env.CLASSIC_TEST_CALLERS ?? '')
      .split(',')
      .map((n) => n.replace(/[^\d+]/g, ''))
      .filter(Boolean),
    realtime: {
      streamUrl:
        env.REALTIME_STREAM_URL ||
        'wss://d13xgh37041hty.cloudfront.net/realtime/stream',
      model: env.REALTIME_MODEL || 'gpt-realtime-2.1-mini',
      voice: env.REALTIME_VOICE || 'marin',
      // Cuánto piensa antes de contestar (low | medium | high). medium: usa mejor el contexto del pedido, tarda un poco más.
      reasoningEffort: env.REALTIME_REASONING || 'medium',
      // Velocidad de la voz: un poco más lenta que la normal (hablaba muy rápido en partes).
      speed: Number(env.REALTIME_SPEED) || 0.95,
    },
    callPickupWait: (env.CALL_PICKUP_WAIT ?? '10 to 15 minutes').trim(),
    callSilenceMs: Math.max(0, Number(env.CALL_SILENCE_MS ?? 3_800) || 0),
    callPauseMs: Math.max(0, Number(env.CALL_PAUSE_MS ?? 1_300) || 0),
    callReplyDelayMs: Math.max(0, Number(env.CALL_REPLY_DELAY_MS ?? 1000) || 0),
    transferAmd: (['premium', 'disabled'].includes(
      (env.TRANSFER_AMD ?? '').trim(),
    )
      ? (env.TRANSFER_AMD ?? '').trim()
      : 'detect') as 'detect' | 'premium' | 'disabled',
    callRecording: {
      until: (env.CALL_RECORDING_UNTIL ?? '').trim(),
      notice: (env.CALL_RECORDING_NOTICE ?? '').trim(),
    },
    db: {
      host: env.DB_HOST || 'localhost',
      port: Number(env.DB_PORT ?? 5433),
      user: env.DB_USER || 'otoro',
      password: env.DB_PASSWORD || 'otoro',
      name: env.DB_NAME || 'otoro',
      ssl: env.DB_SSL === 'true',
    },
  };
};
