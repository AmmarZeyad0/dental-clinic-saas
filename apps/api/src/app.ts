import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { config } from './config.js';
import { getPool } from './db.js';
import { AppError, errorHandler } from './lib/errors.js';
import { requireAuth } from './middleware/auth.js';
import { appointmentsRouter, dashboardRouter } from './routes/appointments.js';
import { authRouter } from './routes/auth.js';
import { billingRouter } from './routes/billing.js';
import { clinicalRouter } from './routes/clinical.js';
import { patientsRouter } from './routes/patients.js';
import { settingsRouter } from './routes/settings.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // behind the load balancer / nginx

  app.use(helmet());
  app.use(express.json({ limit: '6mb' }));
  app.use(cookieParser());

  // Dev-only CORS for the Vite server. In production the web app is same-origin.
  if (config.corsOrigins.length) {
    app.use((req, res, next) => {
      const origin = req.get('origin');
      if (origin && config.corsOrigins.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Requested-With');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE');
        res.setHeader('Vary', 'Origin');
      }
      if (req.method === 'OPTIONS') return void res.sendStatus(204);
      next();
    });
  }

  // CSRF protection: browsers cannot send this custom header cross-site
  // without a CORS preflight, which we do not allow.
  app.use((req: Request, _res: Response, next: NextFunction) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('x-requested-with') !== 'clinic-app') {
      throw new AppError(403, 'CSRF', 'Missing request header');
    }
    next();
  });

  // Request log without query strings or bodies (they can contain patient data).
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      if (config.env === 'test') return;
      console.log(JSON.stringify({ level: 'info', method: req.method, path: req.path.replace(/[0-9a-f-]{36}/g, ':id'), status: res.statusCode, ms: Date.now() - start }));
    });
    next();
  });

  app.get('/api/health', async (_req, res) => {
    await getPool().query('select 1');
    res.json({ ok: true });
  });

  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: config.env === 'test' ? 1000 : 30, standardHeaders: 'draft-7', legacyHeaders: false });
  app.use('/api/auth/login', authLimiter);
  app.use('/api/auth/signup', authLimiter);
  app.use('/api/auth/mfa/verify', authLimiter);
  app.use('/api/auth', authRouter);

  const authed = requireAuth();
  app.use('/api/settings', authed, settingsRouter);
  app.use('/api/patients', authed, patientsRouter);
  app.use('/api/appointments', authed, appointmentsRouter);
  app.use('/api/dashboard', authed, dashboardRouter);
  app.use('/api', authed, clinicalRouter);
  app.use('/api', authed, billingRouter);

  app.use('/api', () => {
    throw new AppError(404, 'NOT_FOUND', 'Unknown endpoint');
  });
  app.use(errorHandler);
  return app;
}
