// Everything read from the environment, in one place. Secrets live only here (and in .env); settings in the
// database hold the non-secret choices and say whether each integration is configured.
const env = (k: string) => process.env[k]?.trim() || undefined;
const list = (k: string) => (env(k) ?? '').split(',').map((s) => s.trim()).filter(Boolean);

export function loadConfig() {
  const port = Number(env('PORT') ?? 9000);
  const publicUrl = (env('PUBLIC_URL') ?? `http://localhost:${port}`).replace(/\/$/, '');
  const storefrontUrl = (env('STOREFRONT_URL') ?? 'http://localhost:8000').replace(/\/$/, '');
  const adminUrl = (env('ADMIN_URL') ?? 'http://localhost:5173').replace(/\/$/, '');
  return {
    env: env('NODE_ENV') ?? 'development',
    port,
    host: env('HOST') ?? '0.0.0.0',
    databaseUrl: env('DATABASE_URL'),
    // Local folder for PGlite when DATABASE_URL is unset (a zero-setup demo; not for production).
    pgliteDir: env('PGLITE_DIR') ?? './data/pglite',
    publicUrl,
    storefrontUrl,
    adminUrl,
    corsOrigins: [storefrontUrl, adminUrl, ...list('CORS_ORIGINS')],
    cookieSecret: env('COOKIE_SECRET') ?? 'dev-only-cookie-secret-change-me',
    // Uploads: local disk by default; S3/MinIO when the S3_* variables are set (src/modules/media/storage.ts).
    uploadsDir: env('UPLOADS_DIR') ?? './uploads',
    s3: env('S3_BUCKET') ? {
      bucket: env('S3_BUCKET')!, region: env('S3_REGION') ?? 'us-east-1', endpoint: env('S3_ENDPOINT'),
      accessKeyId: env('S3_ACCESS_KEY_ID') ?? '', secretAccessKey: env('S3_SECRET_ACCESS_KEY') ?? '',
      publicUrl: (env('S3_PUBLIC_URL') ?? '').replace(/\/$/, ''),
    } : null,
    // Shared secret for server-to-server calls (cron runners, the storefront's server-side revalidation).
    internalSecret: env('INTERNAL_SECRET'),
    secrets: {
      // Payments
      sslcommerzStoreId: env('SSLCOMMERZ_STORE_ID'),
      sslcommerzStorePassword: env('SSLCOMMERZ_STORE_PASSWORD'),
      sslcommerzSandbox: env('SSLCOMMERZ_SANDBOX') !== 'false',
      bkashAppKey: env('BKASH_APP_KEY'),
      bkashAppSecret: env('BKASH_APP_SECRET'),
      bkashUsername: env('BKASH_USERNAME'),
      bkashPassword: env('BKASH_PASSWORD'),
      bkashSandbox: env('BKASH_SANDBOX') !== 'false',
      // Couriers
      steadfastApiKey: env('STEADFAST_API_KEY'),
      steadfastSecretKey: env('STEADFAST_SECRET_KEY'),
      redxApiToken: env('REDX_API_TOKEN'),
      redxSandbox: env('REDX_SANDBOX') === 'true',
      pathaoClientId: env('PATHAO_CLIENT_ID'),
      pathaoClientSecret: env('PATHAO_CLIENT_SECRET'),
      pathaoUsername: env('PATHAO_USERNAME'),
      pathaoPassword: env('PATHAO_PASSWORD'),
      pathaoStoreId: env('PATHAO_STORE_ID'),
      pathaoSandbox: env('PATHAO_SANDBOX') === 'true',
      // Notifications
      resendApiKey: env('RESEND_API_KEY'),
      smsApiKey: env('SMS_API_KEY'),
      telegramBotToken: env('TELEGRAM_BOT_TOKEN'),
      // Sign-in
      googleClientId: env('GOOGLE_CLIENT_ID'),
      googleClientSecret: env('GOOGLE_CLIENT_SECRET'),
      // Tracking
      metaCapiToken: env('META_CAPI_ACCESS_TOKEN'),
      // Channels: one Meta app serves Messenger, Instagram and WhatsApp.
      metaAppSecret: env('META_APP_SECRET'),
      metaVerifyToken: env('META_VERIFY_TOKEN'),
      metaPageAccessToken: env('META_PAGE_ACCESS_TOKEN'),
      whatsappToken: env('WHATSAPP_TOKEN'),
      whatsappPhoneNumberId: env('WHATSAPP_PHONE_NUMBER_ID'),
      // The AI sales agent. AI_PROVIDER: anthropic | openai (any OpenAI-compatible API: OpenAI, Gemini's
      // OpenAI endpoint, OpenRouter, Ollama). AI_FALLBACK_* is tried when the first provider fails.
      ai: {
        provider: (env('AI_PROVIDER') ?? 'anthropic') as 'anthropic' | 'openai',
        apiKey: env('AI_API_KEY'),
        model: env('AI_MODEL'),
        baseUrl: env('AI_BASE_URL'),
      },
      aiFallback: env('AI_FALLBACK_API_KEY') ? {
        provider: (env('AI_FALLBACK_PROVIDER') ?? 'openai') as 'anthropic' | 'openai',
        apiKey: env('AI_FALLBACK_API_KEY'),
        model: env('AI_FALLBACK_MODEL'),
        baseUrl: env('AI_FALLBACK_BASE_URL'),
      } : null,
    },
  };
}

export type Config = ReturnType<typeof loadConfig>;
