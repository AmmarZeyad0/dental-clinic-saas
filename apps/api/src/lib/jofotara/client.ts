import { requestBody } from './ubl.js';

export const JOFOTARA_PRODUCTION_URL = 'https://backend.jofotara.gov.jo';
const PATH = '/core/invoices/';

/**
 * What happened to one submission. The difference that matters:
 *  - not_sent: the request never reached JoFotara; safe to send again.
 *  - unknown:  it may have been recorded (timeout, unclear answer). Sending a NEW
 *              document could create a duplicate tax record, so only the SAME XML
 *              may be resent, and only after a person has checked.
 */
export type Outcome =
  | { status: 'accepted'; qr: string; govUuid?: string; raw: string; alreadySubmitted?: boolean }
  | { status: 'rejected'; errors: string[]; raw: string }
  | { status: 'unknown'; message: string; raw?: string }
  | { status: 'not_sent'; message: string };

// Failures that happen before a byte of the request can have reached the server.
const NOT_DELIVERED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);
const SUCCESS = new Set(['SUBMITTED', 'PASS']);
const REJECTION = new Set(['NOT_SUBMITTED', 'ERROR', 'REJECT', 'REJECTED']);

export async function submit(opts: {
  baseUrl: string; clientId: string; secretKey: string; xml: string; timeoutMs?: number;
}): Promise<Outcome> {
  let res: Response;
  try {
    res = await fetch(new URL(PATH, opts.baseUrl), {
      method: 'POST',
      headers: { 'Client-Id': opts.clientId, 'Secret-Key': opts.secretKey, 'Content-Type': 'application/json' },
      body: requestBody(opts.xml),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
    });
  } catch (e) {
    const err = e as { name?: string; code?: string; message?: string; cause?: { code?: string; name?: string; message?: string } };
    if (err.name === 'TimeoutError' || err.cause?.name === 'TimeoutError') {
      return { status: 'unknown', message: 'JoFotara did not answer in time. The invoice may have been recorded.' };
    }
    const code = err.cause?.code ?? err.code;
    if (code && NOT_DELIVERED.has(code)) return { status: 'not_sent', message: `Could not reach JoFotara (${code}).` };
    // fetch refuses some URLs before connecting (e.g. a blocked port): nothing was sent.
    if (err.cause?.message === 'bad port') return { status: 'not_sent', message: 'JoFotara address uses a port that cannot be used.' };
    const detail = code ?? err.cause?.message ?? err.message;
    return { status: 'unknown', message: `The connection failed${detail ? ` (${detail})` : ''} after the request may have been delivered.` };
  }
  let raw: string;
  try {
    raw = await res.text();
  } catch {
    return { status: 'unknown', message: 'The answer from JoFotara was cut off.' };
  }
  return classify(res.status, raw);
}

/** Accepted needs HTTP success, an explicit success status and a QR code. Anything unclear is unknown. */
export function classify(httpStatus: number, raw: string): Outcome {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    if (httpStatus === 401 || httpStatus === 403) return { status: 'rejected', errors: ['JoFotara refused the Client-Id / Secret-Key.'], raw };
    return { status: 'unknown', message: `HTTP ${httpStatus}, answer is not JSON.`, raw };
  }
  if (!body || typeof body !== 'object') return { status: 'unknown', message: `HTTP ${httpStatus}, unexpected answer.`, raw };

  const results = field(body, 'EINV_RESULTS');
  const statuses = [field(body, 'EINV_STATUS'), field(results, 'status')]
    .map((s) => (typeof s === 'string' ? s.trim().toUpperCase() : ''));
  const errors = messages(field(results, 'ERRORS'));
  let qr = '';
  let govUuid: string | undefined;
  walk(body, (k, v) => {
    const key = k.toUpperCase();
    if (!qr && key === 'EINV_QR' && typeof v === 'string' && v.trim()) qr = v.trim();
    if (!govUuid && ['EINV_INV_UUID', 'EINV_UUID'].includes(key) && typeof v === 'string' && v.trim()) govUuid = v.trim();
  });

  const ok = httpStatus >= 200 && httpStatus < 300;
  const already = statuses.includes('ALREADY_SUBMITTED');
  const success = statuses.some((s) => SUCCESS.has(s));
  const rejection = statuses.some((s) => REJECTION.has(s)) || errors.length > 0;

  if (ok && (success || already) && qr && !rejection) return { status: 'accepted', qr, govUuid, raw, alreadySubmitted: already };
  if (httpStatus === 401 || httpStatus === 403) return { status: 'rejected', errors: errors.length ? errors : ['JoFotara refused the Client-Id / Secret-Key.'], raw };
  if (rejection && !success && !qr) return { status: 'rejected', errors: errors.length ? errors : ['JoFotara rejected the invoice.'], raw };
  if (already) return { status: 'unknown', message: 'JoFotara says this invoice was already submitted but sent no QR code. Check it in the JoFotara portal.', raw };
  return { status: 'unknown', message: `HTTP ${httpStatus} without a clear answer.`, raw };
}

function field(o: unknown, name: string): unknown {
  if (!o || typeof o !== 'object') return undefined;
  const key = Object.keys(o).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? (o as Record<string, unknown>)[key] : undefined;
}

function messages(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((m) => {
    if (typeof m === 'string') return m;
    if (m && typeof m === 'object') {
      const code = field(m, 'EINV_CODE') ?? field(m, 'code');
      const text = field(m, 'EINV_MESSAGE') ?? field(m, 'message');
      return [code, text].filter(Boolean).join(': ') || JSON.stringify(m);
    }
    return String(m);
  }).slice(0, 20);
}

function walk(v: unknown, fn: (k: string, v: unknown) => void, depth = 0) {
  if (depth > 6 || !v || typeof v !== 'object') return;
  for (const [k, val] of Object.entries(v)) {
    fn(k, val);
    walk(val, fn, depth + 1);
  }
}
