function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing required env var ${name}`);
  return v;
}

const nodeEnv = process.env.NODE_ENV ?? 'development';

export const config = {
  env: nodeEnv,
  isProd: nodeEnv === 'production',
  port: Number(process.env.PORT ?? 4000),
  // App connection: a login role that is a member of clinic_app (subject to RLS).
  databaseUrl: env('DATABASE_URL', 'postgres://clinic_api:clinic_api@localhost:5432/clinic'),
  // Migration connection: the table owner. Only used by migrate/admin scripts.
  migrationDatabaseUrl: env('MIGRATION_DATABASE_URL', 'postgres://postgres@localhost:5432/clinic'),
  databaseSsl: process.env.DATABASE_SSL === 'true',
  sessionHours: Number(process.env.SESSION_HOURS ?? 12),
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
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB ?? 15) * 1024 * 1024,
};
