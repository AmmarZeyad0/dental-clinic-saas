import { config } from '../config.js';

export interface SmsResult {
  ok: boolean;
  ref?: string;
  error?: string;
}

export interface SmsSender {
  send(to: string, body: string): Promise<SmsResult>;
}

/** Development driver: logs a redacted line instead of sending. */
class ConsoleSms implements SmsSender {
  public sent: { to: string; body: string }[] = [];
  async send(to: string, body: string): Promise<SmsResult> {
    this.sent.push({ to, body });
    console.log(JSON.stringify({ level: 'info', msg: 'sms (console driver)', to: to.slice(0, -4) + '****', chars: body.length }));
    return { ok: true, ref: `console-${Date.now()}` };
  }
}

class TwilioSms implements SmsSender {
  async send(to: string, body: string): Promise<SmsResult> {
    const { twilioSid, twilioToken, twilioFrom } = config.sms;
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${twilioSid}:${twilioToken}`).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: to, From: twilioFrom, Body: body }),
    });
    const data = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
    return res.ok ? { ok: true, ref: data.sid } : { ok: false, error: data.message ?? `HTTP ${res.status}` };
  }
}

/**
 * Generic JSON webhook for local SMS gateways. Most Jordanian providers take
 * a POST with number, sender and text; adjust the body below to match yours.
 */
class HttpSms implements SmsSender {
  async send(to: string, body: string): Promise<SmsResult> {
    const res = await fetch(config.sms.httpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.sms.httpApiKey}` },
      body: JSON.stringify({ to, sender: config.sms.httpSender, text: body }),
    });
    const text = await res.text();
    return res.ok ? { ok: true, ref: text.slice(0, 100) } : { ok: false, error: `HTTP ${res.status}` };
  }
}

let sender: SmsSender | null = null;
export function getSms(): SmsSender {
  sender ??=
    config.sms.driver === 'twilio' ? new TwilioSms() : config.sms.driver === 'http' ? new HttpSms() : new ConsoleSms();
  return sender;
}

export function setSms(s: SmsSender): void {
  sender = s;
}

/** Normalises Jordanian numbers to E.164 (+9627XXXXXXXX). Returns null if unusable. */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let p = raw.replace(/[\s\-()]/g, '');
  if (p.startsWith('00')) p = '+' + p.slice(2);
  if (/^07\d{8}$/.test(p)) p = '+962' + p.slice(1);
  if (/^7\d{8}$/.test(p)) p = '+962' + p;
  if (/^9627\d{8}$/.test(p)) p = '+' + p;
  return /^\+\d{8,15}$/.test(p) ? p : null;
}
