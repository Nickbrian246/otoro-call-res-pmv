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
  /** Tiempo estimado para recoger que dice la IA, en inglés ("15 to 20 minutes"). Vacío = no lo da (CALL_PICKUP_WAIT). */
  callPickupWait: string;
  /** Silencio del cliente (ms) antes de la pregunta final "Anything else?" (CALL_SILENCE_MS). */
  callSilenceMs: number;
  /** Pausa tras "Perfect." antes de "Anything else?" (CALL_PAUSE_MS). */
  callPauseMs: number;
  /** Silencio (ms) que se espera, juntando lo dicho, antes de contestar (CALL_REPLY_DELAY_MS). */
  callReplyDelayMs: number;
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
      // Flux detecta el fin de frase con un modelo (más rápido y corta menos al cliente). Solo inglés:
      // en español la sesión usa nova-3.
      sttModel: env.TELNYX_STT_MODEL ?? 'deepgram/flux',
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
    callPickupWait: (env.CALL_PICKUP_WAIT ?? '20 to 25 minutes').trim(),
    callSilenceMs: Math.max(0, Number(env.CALL_SILENCE_MS ?? 3_800) || 0),
    callPauseMs: Math.max(0, Number(env.CALL_PAUSE_MS ?? 1_300) || 0),
    callReplyDelayMs: Math.max(0, Number(env.CALL_REPLY_DELAY_MS ?? 900) || 0),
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
