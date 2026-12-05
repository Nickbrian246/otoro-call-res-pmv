export interface AppConfig {
  port: number;
  isProduction: boolean;
  /**
   * Secreto que el AI Assistant de Telnyx manda en el header x-otoro-secret
   * al llamar nuestras webhook tools (guárdalo en Telnyx como integration secret).
   */
  assistantToolSecret: string;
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
    assistantToolSecret: env.ASSISTANT_TOOL_SECRET ?? '',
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
