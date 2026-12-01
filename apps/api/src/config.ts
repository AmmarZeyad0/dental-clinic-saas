const nodeEnv = process.env.NODE_ENV ?? 'development';

/**
 * Database URLs come either whole (DATABASE_URL) or in parts (DB_HOST, DB_NAME,
 * user and password). Parts are what ECS injects from Secrets Manager.
 */
function dbUrl(whole: string | undefined, user: string | undefined, password: string | undefined, fallback: string): string {
  if (whole) return whole;
  const host = process.env.DB_HOST;
  if (!host || !user) return fallback;
  const port = process.env.DB_PORT ?? '5432';
  const name = process.env.DB_NAME ?? 'clinic';
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password ?? '')}@${host}:${port}/${name}`;
}

export const config = {
  env: nodeEnv,
  isProd: nodeEnv === 'production',
  port: Number(process.env.PORT ?? 4000),
  // App connection: a login role that is a member of clinic_app (subject to RLS).
  databaseUrl: dbUrl(process.env.DATABASE_URL, process.env.APP_DB_USER, process.env.APP_DB_PASSWORD,
    'postgres://clinic_api:clinic_api@localhost:5432/clinic'),
  // Migration connection: the table owner. Only used by migrate/admin scripts.
  migrationDatabaseUrl: dbUrl(process.env.MIGRATION_DATABASE_URL, process.env.MIGRATION_DB_USER, process.env.MIGRATION_DB_PASSWORD,
    'postgres://postgres@localhost:5432/clinic'),
  databaseSsl: process.env.DATABASE_SSL === 'true',
  // CA bundle for verifying the database certificate (the RDS bundle is baked into the image).
  databaseSslCaFile: process.env.DATABASE_SSL_CA_FILE ?? '',
  sessionHours: Number(process.env.SESSION_HOURS ?? 12),
  // Sign-in / sign-up attempts per IP per 15 minutes. Raised only for automated end-to-end runs.
  authRateLimit: Number(process.env.AUTH_RATE_LIMIT ?? (nodeEnv === 'test' ? 1000 : 30)),
  // Comma-separated origins allowed to call the API from a browser (dev only; prod serves same-origin).
  corsOrigins: (process.env.CORS_ORIGINS ?? '').split(',').filter(Boolean),
  storage: {
    driver: (process.env.STORAGE_DRIVER ?? 'local') as 'local' | 's3',
    localDir: process.env.STORAGE_LOCAL_DIR ?? './data/uploads',
    s3Bucket: process.env.S3_BUCKET ?? '',
    s3Region: process.env.AWS_REGION ?? 'me-central-1',
  },
  sms: {
    driver: (process.env.SMS_DRIVER ?? 'console') as 'console' | 'twilio' | 'http',
    twilioSid: process.env.TWILIO_ACCOUNT_SID ?? '',
    twilioToken: process.env.TWILIO_AUTH_TOKEN ?? '',
    twilioFrom: process.env.TWILIO_FROM ?? '',
    httpUrl: process.env.SMS_HTTP_URL ?? '',
    httpApiKey: process.env.SMS_HTTP_API_KEY ?? '',
    httpSender: process.env.SMS_HTTP_SENDER ?? '',
  },
  workerIntervalMs: Number(process.env.WORKER_INTERVAL_MS ?? 5 * 60 * 1000),
  // 32 random bytes, base64. Encrypts secrets stored in the database (JoFotara keys).
  dataEncryptionKey: process.env.DATA_ENCRYPTION_KEY ?? '',
  jofotara: {
    url: process.env.JOFOTARA_URL ?? 'https://backend.jofotara.gov.jo',
    // JoFotara has no test environment: anything sent to the real one is a real tax record.
    // Sending there is refused unless this is set, which only the production deployment does.
    allowLive: process.env.JOFOTARA_ALLOW_LIVE === 'true',
    timeoutMs: Number(process.env.JOFOTARA_TIMEOUT_MS ?? 30_000),
  },
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB ?? 15) * 1024 * 1024,
};
