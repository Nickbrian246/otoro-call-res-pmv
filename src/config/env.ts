export interface AppConfig {
  port: number;
  isProduction: boolean;
  publicBaseUrl: string;
  openai: { apiKey: string; model: string };
  twilio: { authToken: string; validateSignature: boolean };
  voice: {
    language: string;
    spanishLanguage: string;
    ttsProvider: string;
    ttsVoice: string;
  };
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
    publicBaseUrl: (env.PUBLIC_BASE_URL ?? '').replace(/\/+$/, ''),
    openai: {
      apiKey: env.OPENAI_API_KEY ?? '',
      model: env.OPENAI_MODEL || 'gpt-4.1-mini',
    },
    twilio: {
      authToken: env.TWILIO_AUTH_TOKEN ?? '',
      validateSignature: env.TWILIO_VALIDATE_SIGNATURE === 'true',
    },
    voice: {
      language: env.VOICE_LANGUAGE || 'en-US',
      spanishLanguage: env.VOICE_LANGUAGE_ES || 'es-US',
      ttsProvider: env.VOICE_TTS_PROVIDER ?? '',
      ttsVoice: env.VOICE_TTS_VOICE ?? '',
    },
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
