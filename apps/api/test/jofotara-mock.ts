import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';

/**
 * A stand-in for JoFotara (POST /core/invoices/), because the real service has
 * no test environment. It checks the rules of the ISTD technical guide v1.4
 * independently of our builder (its own parsing and arithmetic), answers in
 * JoFotara's shape, and remembers what it accepted so duplicates and returns
 * behave like the real thing would.
 *
 * Modes simulate bad days: 'reject' (refuse everything), 'timeout' (answer too
 * late), 'garbage' (unreadable answer), 'already' (record, then claim it was
 * already submitted).
 */
export type MockMode = 'normal' | 'reject' | 'timeout' | 'garbage';

export interface StoredDoc {
  seller: string; // tax number: JoFotara keeps each taxpayer's documents and counter apart
  id: string; uuid: string; icv: number; typeName: string; code: string; payable: number;
  lines: { id: string; name: string; ext: number }[]; buyerName: string | null; xml: string; qr: string;
  billingRef?: { id: string; uuid: string; total: number };
}

export interface Mock {
  url: string;
  docs: StoredDoc[];
  requests: number;
  mode: MockMode;
  credentials: { clientId: string; secretKey: string };
  timeoutDelayMs: number;
  close: () => Promise<void>;
}

const all = (xml: string, re: RegExp) => [...xml.matchAll(re)].map((m) => m[1]);
const one = (xml: string, re: RegExp) => re.exec(xml)?.[1];
const num = (s: string | undefined) => (s === undefined ? NaN : Number(s));
const near = (a: number, b: number, eps = 0.000_001) => Math.abs(a - b) <= eps;

/** Returns JoFotara-style error messages for a document, empty if it passes. */
export function check(xml: string, store: StoredDoc[]): { errors: string[]; doc?: StoredDoc } {
  const errors: string[] = [];
  const err = (code: string, msg: string) => errors.push(`${code}: ${msg}`);
  if (!xml.startsWith('<?xml')) err('XML', 'not an XML document');
  if (one(xml, /<cbc:ProfileID>([^<]*)</) !== 'reporting:1.0') err('HDR-001', 'ProfileID must be reporting:1.0');
  const id = one(xml, /<cbc:ID>([^<]*)<\/cbc:ID>\s*<cbc:UUID>/) ?? '';
  const uuid = one(xml, /<\/cbc:ID>\s*<cbc:UUID>([^<]*)</) ?? '';
  if (!id) err('HDR-002', 'invoice ID missing');
  if (!/^[0-9a-f-]{36}$/i.test(uuid)) err('HDR-003', 'UUID invalid');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(one(xml, /<cbc:IssueDate>([^<]*)</) ?? '')) err('HDR-004', 'IssueDate must be yyyy-mm-dd');
  const typeM = /<cbc:InvoiceTypeCode name="([^"]*)">([^<]*)</.exec(xml);
  const typeName = typeM?.[1] ?? '';
  const code = typeM?.[2] ?? '';
  if (!/^0[12][12]$/.test(typeName) || !['388', '381'].includes(code)) err('HDR-005', `invoice type ${typeName}/${code} not allowed`);
  if (one(xml, /<cbc:DocumentCurrencyCode>([^<]*)</) !== 'JOD') err('HDR-006', 'currency must be JOD');
  const icv = num(one(xml, /<cbc:ID>ICV<\/cbc:ID>\s*<cbc:UUID>([^<]*)</));
  if (!Number.isInteger(icv) || icv < 1) err('HDR-007', 'ICV must be a positive integer');

  const supplier = one(xml, /<cac:AccountingSupplierParty>([\s\S]*?)<\/cac:AccountingSupplierParty>/) ?? '';
  if (!/^\d{8,12}$/.test(one(supplier, /<cbc:CompanyID>([^<]*)</) ?? '')) err('PTY-001', 'seller tax number must be 8-12 digits');
  if (!one(supplier, /<cbc:RegistrationName>([^<]+)</)) err('PTY-002', 'seller name missing');
  if (!/^\d+$/.test(one(xml, /<cac:SellerSupplierParty>[\s\S]*?<cbc:ID>([^<]*)</) ?? '')) err('PTY-003', 'income source sequence missing');
  const customer = one(xml, /<cac:AccountingCustomerParty>([\s\S]*?)<\/cac:AccountingCustomerParty>/) ?? '';
  const buyerName = one(customer, /<cbc:RegistrationName>([^<]+)</) ?? null;
  if (!/schemeID="(NIN|PN|TN)">\d+</.test(customer)) err('PTY-005', 'buyer ID must be digits with scheme NIN, PN or TN');

  const sales = typeName[2] === '2';
  const lineXml = all(xml, /<cac:InvoiceLine>([\s\S]*?)<\/cac:InvoiceLine>/g);
  if (!lineXml.length) err('LIN-001', 'no lines');
  let sumGross = 0, sumDisc = 0, sumExt = 0, sumTax = 0;
  const lines: StoredDoc['lines'] = [];
  for (const l of lineXml) {
    const lid = one(l, /<cbc:ID>([^<]*)</) ?? '';
    const qty = num(one(l, /<cbc:InvoicedQuantity[^>]*>([^<]*)</));
    const ext = num(one(l, /<cbc:LineExtensionAmount[^>]*>([^<]*)</));
    const price = num(one(l, /<cbc:PriceAmount[^>]*>([^<]*)</));
    const disc = num(one(l, /<cac:Price>[\s\S]*?<cbc:Amount[^>]*>([^<]*)</));
    if (!near(ext, price * qty - disc, 0.000_002)) err('LIN-002', `line ${lid}: LineExtensionAmount ${ext} != price × qty − discount`);
    if (sales) {
      const tax = num(one(l, /<cac:TaxTotal>\s*<cbc:TaxAmount[^>]*>([^<]*)</));
      const rounding = num(one(l, /<cbc:RoundingAmount[^>]*>([^<]*)</));
      const cat = one(l, /<cac:TaxCategory>\s*<cbc:ID[^>]*>([^<]*)</);
      const pct = num(one(l, /<cbc:Percent>([^<]*)</));
      if (!['S', 'Z', 'O'].includes(cat ?? '')) err('TAX-001', `line ${lid}: tax category ${cat}`);
      if (cat === 'S' && ![1, 2, 3, 4, 5, 7, 8, 10, 16].includes(pct)) err('TAX-002', `line ${lid}: rate ${pct} not allowed`);
      if (cat !== 'S' && pct !== 0) err('TAX-003', `line ${lid}: ${cat} must be 0%`);
      if (!near(tax, ext * (pct / 100), 0.001)) err('TAX-004', `line ${lid}: tax ${tax} != amount × rate`);
      if (!near(rounding, ext + tax)) err('TAX-005', `line ${lid}: RoundingAmount != amount + tax`);
      sumTax += tax;
    } else if (/<cac:TaxTotal>/.test(l)) {
      err('TAX-006', `line ${lid}: income invoices carry no tax`);
    }
    sumGross += price * qty;
    sumDisc += disc;
    sumExt += ext;
    lines.push({ id: lid, name: one(l, /<cbc:Name>([^<]*)</) ?? '', ext });
  }
  const total = (tag: string) => num(one(xml, new RegExp(`<cac:LegalMonetaryTotal>[\\s\\S]*?<cbc:${tag}[^>]*>([^<]*)<`)));
  if (!near(total('TaxExclusiveAmount'), sumGross, 0.000_01)) err('TOT-001', 'TaxExclusiveAmount != Σ price × qty');
  if (!near(total('AllowanceTotalAmount'), sumDisc, 0.000_01)) err('TOT-002', 'AllowanceTotalAmount != Σ discounts');
  const docAllowance = num(one(xml, /<cbc:AllowanceChargeReason>discount<\/cbc:AllowanceChargeReason>\s*<cbc:Amount[^>]*>([^<]*)</));
  if (!near(docAllowance, sumDisc, 0.000_01)) err('TOT-003', 'document discount != Σ line discounts');
  const inclusive = total('TaxInclusiveAmount');
  if (!near(inclusive, sumExt + sumTax, 0.000_01)) err('TOT-004', 'TaxInclusiveAmount != Σ amounts + tax');
  const payable = total('PayableAmount');
  if (!near(payable, inclusive)) err('TOT-005', 'PayableAmount != TaxInclusiveAmount');
  if (sales && !near(num(one(xml, /<\/cac:AllowanceCharge>\s*<cac:TaxTotal>\s*<cbc:TaxAmount[^>]*>([^<]*)</)), sumTax, 0.000_01)) {
    err('TOT-006', 'document tax != Σ line tax');
  }
  if (typeName[1] === '2' && !buyerName) err('PTY-007', 'a receivable invoice needs the buyer name');

  let billingRef: StoredDoc['billingRef'];
  if (code === '381') {
    const refId = one(xml, /<cac:InvoiceDocumentReference>\s*<cbc:ID>([^<]*)</);
    const refUuid = one(xml, /<cac:InvoiceDocumentReference>[\s\S]*?<cbc:UUID>([^<]*)</);
    const refTotal = num(one(xml, /<cbc:DocumentDescription>([^<]*)</));
    const original = store.find((d) => d.code === '388' && d.id === refId && d.uuid === refUuid);
    if (!original) err('RET-001', 'return references an invoice JoFotara does not have');
    else {
      if (!near(refTotal, original.payable, 0.000_01)) err('RET-002', 'return states a different original total');
      if (original.typeName !== typeName) err('RET-003', 'return type must match the original');
      const returned = store.filter((d) => d.billingRef?.id === refId).reduce((s, d) => s + d.payable, 0);
      if (returned + payable > original.payable + 0.000_01) err('RET-004', 'returns exceed the original invoice');
      for (const l of lines) {
        const o = original.lines.find((x) => x.id === l.id);
        if (!o || o.name !== l.name) err('RET-005', `return line ${l.id} does not match the original`);
      }
    }
    if (!one(xml, /<cbc:InstructionNote>([^<]+)</)) err('RET-006', 'a return needs a reason');
    billingRef = { id: refId ?? '', uuid: refUuid ?? '', total: refTotal };
  }
  if (errors.length) return { errors };
  return {
    errors,
    doc: { seller: one(supplier, /<cbc:CompanyID>([^<]*)</) ?? '', id, uuid, icv, typeName, code, payable, lines, buyerName, xml, qr: '', billingRef },
  };
}

export async function startJofotaraMock(credentials = { clientId: 'test-client', secretKey: 'test-secret' }, port = 0, host = '127.0.0.1'): Promise<Mock> {
  const state: Omit<Mock, 'url' | 'close'> = { docs: [], requests: 0, mode: 'normal', credentials, timeoutDelayMs: 1500 };
  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      state.requests++;
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(typeof body === 'string' ? body : JSON.stringify(body));
      };
      const rejected = (errors: string[]) => send(400, {
        EINV_RESULTS: { status: 'ERROR', INFO: [], WARNINGS: [], ERRORS: errors.map((e) => ({ EINV_CODE: e.split(':')[0], EINV_MESSAGE: e })) },
        EINV_STATUS: 'NOT_SUBMITTED',
      });

      if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true });
      if (req.method !== 'POST' || req.url !== '/core/invoices/') return send(404, { message: 'not found' });
      if (req.headers['client-id'] !== state.credentials.clientId || req.headers['secret-key'] !== state.credentials.secretKey) {
        return send(401, 'Unauthorized');
      }
      if (state.mode === 'garbage') return send(502, '<html>Bad gateway</html>');
      if (state.mode === 'reject') return rejected(['SYS-001: service refused the document']);

      let xml = '';
      try {
        xml = Buffer.from(JSON.parse(raw).invoice, 'base64').toString('utf8');
      } catch {
        return rejected(['REQ-001: body must be {"invoice": base64}']);
      }
      const answer = () => {
        const seller = one(xml, /<cac:AccountingSupplierParty>[\s\S]*?<cbc:CompanyID>([^<]*)</) ?? '';
        const mine = state.docs.filter((d) => d.seller === seller);
        const { errors, doc } = check(xml, mine);
        const id = doc?.id ?? '';
        const uuid = doc?.uuid ?? '';
        const existing = mine.find((d) => d.id === id && d.uuid === uuid);
        if (existing) {
          return send(200, { EINV_RESULTS: { status: 'PASS', ERRORS: [] }, EINV_STATUS: 'ALREADY_SUBMITTED', EINV_QR: existing.qr, EINV_INV_UUID: uuid });
        }
        if (!doc) return rejected(errors);
        if (mine.some((d) => d.icv === doc.icv)) return rejected([`ICV-001: ICV ${doc.icv} already used`]);
        doc.qr = Buffer.from(`JOFOTARA|${doc.id}|${doc.uuid}|${doc.payable.toFixed(3)}|${randomUUID()}`).toString('base64');
        state.docs.push(doc);
        return send(200, {
          EINV_RESULTS: { status: 'PASS', INFO: [], WARNINGS: [], ERRORS: [] },
          EINV_STATUS: 'SUBMITTED', EINV_QR: doc.qr, EINV_INV_UUID: uuid, EINV_NUM: doc.id,
        });
      };
      // 'timeout': JoFotara records the document but the answer arrives too late.
      if (state.mode === 'timeout') return void setTimeout(answer, state.timeoutDelayMs);
      answer();
    });
  });
  await new Promise<void>((r) => server.listen(port, host, r));
  const mock = state as Mock;
  mock.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mock.close = () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); });
  return mock;
}
