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
  };
  voice: { en: VoiceLanguageConfig; es: VoiceLanguageConfig };
  /** Llave para los endpoints de administración (números de gerentes). */
  adminApiKey: string;
  restaurantName: string;
  db: {
    host: string;
    port: number;
    user: string;
    password: string;
    name: string;
  };
}

export default (): AppConfig => {
  const env = process.env;
  return {
    port: Number(env.PORT ?? 3000),
    isProduction: env.NODE_ENV === 'production',
    openai: {
      apiKey: env.OPENAI_API_KEY ?? '',
      model: env.OPENAI_MODEL || 'gpt-4.1-mini',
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
      sttModel: env.TELNYX_STT_MODEL ?? 'deepgram/nova-3',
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
    restaurantName: env.RESTAURANT_NAME || 'Otoro Hibachi Leeds',
    db: {
      host: env.DB_HOST || 'localhost',
      port: Number(env.DB_PORT ?? 5433),
      user: env.DB_USER || 'otoro',
      password: env.DB_PASSWORD || 'otoro',
      name: env.DB_NAME || 'otoro',
    },
  };
};
