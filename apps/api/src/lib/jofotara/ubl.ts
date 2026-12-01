/**
 * JoFotara UBL 2.1 documents (ISTD technical guide for API integration, v1.4).
 *
 * Only what a clinic issues: invoices and full returns (credit notes), on the
 * income track (not registered for sales tax, type 0P1) or the general-sales
 * track (0P2), cash (P=1) or receivable (P=2).
 *
 * Money is handled in integer micro-JOD (1 JOD = 1,000,000) and written with
 * six decimals, so every formula JoFotara checks holds exactly.
 */

export type Track = 'income' | 'sales';
export type Terms = 'cash' | 'receivable';
export type TaxCategory = 'S' | 'Z' | 'O';

export const ALLOWED_RATES = [1, 2, 3, 4, 5, 7, 8, 10, 16];

export interface Seller {
  taxNumber: string;
  name: string;
  incomeSourceSequence: string;
}

/** A line as the clinic charged it: unit price and discount are what the patient pays (tax included). */
export interface LineInput {
  name: string;
  quantity: number;
  unitPrice: string;  // JOD, tax-inclusive
  discount: string;   // JOD, tax-inclusive, for the whole line
  category: TaxCategory;
  rate: number;       // percent; 0 unless category S
}

export interface DocumentInput {
  id: string;
  uuid: string;
  icv: number;
  issueDate: string; // YYYY-MM-DD
  track: Track;
  terms: Terms;
  seller: Seller;
  /** Patient name. Only written when the law needs it (receivable, or cash above 10,000 JOD). */
  buyerName: string;
  lines: LineInput[];
  note?: string;
}

export interface ReturnInput {
  id: string;
  uuid: string;
  icv: number;
  issueDate: string;
  reason: string;
  original: DocumentInput;
}

interface Line {
  no: number;
  name: string;
  quantity: bigint;   // micro units
  unitPrice: bigint;  // micro-JOD, before tax
  discount: bigint;   // micro-JOD, before tax
  extension: bigint;  // unitPrice × quantity − discount
  tax: bigint;
  category: TaxCategory;
  rate: number;
}

export class EinvoiceError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

// ------------------------------------------------------------------ money
const SCALE = 1_000_000n;

/** "12.345" (or a number) to micro-JOD, half-up. */
export function micro(v: string | number): bigint {
  const s = typeof v === 'number' ? v.toFixed(6) : v.trim();
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) throw new EinvoiceError('AMOUNT', `Not an amount: ${v}`);
  const frac = (m[3] ?? '').padEnd(7, '0');
  const value = BigInt(m[2]) * SCALE + BigInt(frac.slice(0, 6)) + (Number(frac[6]) >= 5 ? 1n : 0n);
  return m[1] ? -value : value;
}

export function format6(v: bigint): string {
  const sign = v < 0n ? '-' : '';
  const a = v < 0n ? -v : v;
  return `${sign}${a / SCALE}.${String(a % SCALE).padStart(6, '0')}`;
}

/** a × b ÷ d, half-up, non-negative inputs. */
const mulDiv = (a: bigint, b: bigint, d: bigint) => (2n * a * b + d) / (2n * d);

/** Splits `total` over `weights` in proportion; the shares add up to `total` exactly. */
export function allocate(total: bigint, weights: bigint[]): bigint[] {
  const sum = weights.reduce((a, b) => a + b, 0n);
  if (total === 0n) return weights.map(() => 0n);
  if (sum <= 0n) throw new EinvoiceError('ALLOCATE', 'Cannot spread a discount over lines worth nothing');
  const shares = weights.map((w) => (total * w) / sum);
  let left = total - shares.reduce((a, b) => a + b, 0n);
  const order = weights
    .map((w, i) => ({ i, rem: (total * w) % sum }))
    .sort((a, b) => (a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1));
  for (const { i } of order) {
    if (left === 0n) break;
    shares[i] += 1n;
    left -= 1n;
  }
  return shares;
}

// ------------------------------------------------------------------ lines
function computeLines(input: DocumentInput): Line[] {
  if (!input.lines.length) throw new EinvoiceError('NO_LINES', 'An e-invoice needs at least one line');
  return input.lines.map((l, i) => {
    const category = input.track === 'income' ? 'Z' : l.category;
    const rate = category === 'S' ? l.rate : 0;
    if (category === 'S' && !ALLOWED_RATES.includes(rate)) {
      throw new EinvoiceError('TAX_RATE', `Sales tax rate ${rate}% is not one JoFotara accepts`);
    }
    if (!Number.isInteger(l.quantity) || l.quantity < 1) throw new EinvoiceError('QUANTITY', 'Quantity must be a whole number');
    const quantity = BigInt(l.quantity) * SCALE;
    const grossUnit = micro(l.unitPrice);
    const grossDiscount = micro(l.discount);
    const gross = grossUnit * BigInt(l.quantity) - grossDiscount;
    if (grossUnit < 0n || grossDiscount < 0n || gross < 0n) throw new EinvoiceError('AMOUNT', 'Negative amounts are not allowed');

    // Clinic prices include tax. JoFotara wants the price before tax, and the tax on top.
    const divisor = 100n + BigInt(rate);
    const unitPrice = rate ? mulDiv(grossUnit, 100n, divisor) : grossUnit;
    const discount = rate ? mulDiv(grossDiscount, 100n, divisor) : grossDiscount;
    const extension = unitPrice * BigInt(l.quantity) - discount;
    // Tax is what makes the line add up to exactly what the patient paid.
    const tax = input.track === 'income' ? 0n : gross - extension;
    return { no: i + 1, name: l.name, quantity, unitPrice, discount, extension, tax, category, rate };
  });
}

function totals(lines: Line[]) {
  const sum = (f: (l: Line) => bigint) => lines.reduce((s, l) => s + f(l), 0n);
  const allowance = sum((l) => l.discount);
  const extension = sum((l) => l.extension);
  const tax = sum((l) => l.tax);
  return { taxExclusive: extension + allowance, allowance, tax, taxInclusive: extension + tax, payable: extension + tax };
}

/** What the document will say the patient pays, in micro-JOD. */
export function payableOf(input: DocumentInput): bigint {
  return totals(computeLines(input)).payable;
}

// ------------------------------------------------------------------ XML
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
const jo = (tag: string, v: bigint) => `<cbc:${tag} currencyID="JO">${format6(v)}</cbc:${tag}>`;
const typeName = (d: DocumentInput) => `0${d.terms === 'receivable' ? 2 : 1}${d.track === 'income' ? 1 : 2}`;

function category(id: TaxCategory, percent: number) {
  return `<cac:TaxCategory>
          <cbc:ID schemeAgencyID="6" schemeID="UN/ECE 5305">${id}</cbc:ID>
          <cbc:Percent>${percent}</cbc:Percent>
          <cac:TaxScheme>
            <cbc:ID schemeAgencyID="6" schemeID="UN/ECE 5153">VAT</cbc:ID>
          </cac:TaxScheme>
        </cac:TaxCategory>`;
}

function renderLine(l: Line, track: Track, salesReturn: boolean) {
  const taxTotal = track === 'sales' ? `
    <cac:TaxTotal>
      ${jo('TaxAmount', l.tax)}
      ${jo('RoundingAmount', l.extension + l.tax)}
      <cac:TaxSubtotal>${salesReturn ? `
        ${jo('TaxableAmount', l.extension)}` : ''}
        ${jo('TaxAmount', l.tax)}
        ${category(l.category, l.rate)}
      </cac:TaxSubtotal>
    </cac:TaxTotal>` : '';
  return `
  <cac:InvoiceLine>
    <cbc:ID>${l.no}</cbc:ID>
    <cbc:InvoicedQuantity unitCode="PCE">${format6(l.quantity)}</cbc:InvoicedQuantity>
    ${jo('LineExtensionAmount', l.extension)}${taxTotal}
    <cac:Item>
      <cbc:Name>${esc(l.name)}</cbc:Name>
    </cac:Item>
    <cac:Price>
      ${jo('PriceAmount', l.unitPrice)}${salesReturn ? `
      <cbc:BaseQuantity unitCode="C62">1</cbc:BaseQuantity>` : ''}
      <cac:AllowanceCharge>
        <cbc:ChargeIndicator>false</cbc:ChargeIndicator>
        <cbc:AllowanceChargeReason>DISCOUNT</cbc:AllowanceChargeReason>
        ${jo('Amount', l.discount)}
      </cac:AllowanceCharge>
    </cac:Price>
  </cac:InvoiceLine>`;
}

/** JoFotara requires the name only for receivable invoices and cash invoices above 10,000 JOD. */
function buyerNameNeeded(d: DocumentInput, payable: bigint) {
  return d.terms === 'receivable' || payable > 10_000n * SCALE;
}

function renderBuyer(d: DocumentInput, payable: bigint) {
  const name = buyerNameNeeded(d, payable) ? d.buyerName.trim() : '';
  if (buyerNameNeeded(d, payable) && !name) throw new EinvoiceError('BUYER_NAME', 'The patient name is required on this invoice');
  // We do not collect national ID numbers (data minimisation), so the buyer is identified
  // with the walk-in convention TN 0, plus the name where the law asks for it.
  return `
  <cac:AccountingCustomerParty>
    <cac:Party>
      <cac:PartyIdentification>
        <cbc:ID schemeID="TN">0</cbc:ID>
      </cac:PartyIdentification>
      <cac:PostalAddress>
        <cac:Country>
          <cbc:IdentificationCode>JO</cbc:IdentificationCode>
        </cac:Country>
      </cac:PostalAddress>
      <cac:PartyTaxScheme>${d.track === 'sales' ? `
        <cbc:CompanyID>0</cbc:CompanyID>` : ''}
        <cac:TaxScheme>
          <cbc:ID>VAT</cbc:ID>
        </cac:TaxScheme>
      </cac:PartyTaxScheme>${name ? `
      <cac:PartyLegalEntity>
        <cbc:RegistrationName>${esc(name)}</cbc:RegistrationName>
      </cac:PartyLegalEntity>` : ''}
    </cac:Party>
  </cac:AccountingCustomerParty>`;
}

function validateSeller(s: Seller) {
  if (!/^\d{8,12}$/.test(s.taxNumber)) throw new EinvoiceError('SELLER_TAX_NUMBER', 'The tax number must be 8 to 12 digits');
  if (!s.name.trim()) throw new EinvoiceError('SELLER_NAME', 'The registered name is missing');
  if (!/^\d+$/.test(s.incomeSourceSequence)) throw new EinvoiceError('INCOME_SOURCE', 'The income source sequence must be digits');
}

function render(d: DocumentInput, lines: Line[], ret?: { reason: string; originalId: string; originalUuid: string; originalTotal: bigint }) {
  validateSeller(d.seller);
  const t = totals(lines);
  const salesReturn = !!ret && d.track === 'sales';
  const docSubtotals = salesReturn ? [...groupByRate(lines)].map((g) => `
    <cac:TaxSubtotal>
      ${jo('TaxableAmount', g.taxable)}
      ${jo('TaxAmount', g.tax)}
      ${category(g.category, g.rate)}
    </cac:TaxSubtotal>`).join('') : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
         xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
         xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
         xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2">
  <cbc:ProfileID>reporting:1.0</cbc:ProfileID>
  <cbc:ID>${esc(d.id)}</cbc:ID>
  <cbc:UUID>${esc(d.uuid)}</cbc:UUID>
  <cbc:IssueDate>${esc(d.issueDate)}</cbc:IssueDate>
  <cbc:InvoiceTypeCode name="${typeName(d)}">${ret ? '381' : '388'}</cbc:InvoiceTypeCode>${d.note ? `
  <cbc:Note>${esc(d.note)}</cbc:Note>` : ''}
  <cbc:DocumentCurrencyCode>JOD</cbc:DocumentCurrencyCode>
  <cbc:TaxCurrencyCode>JOD</cbc:TaxCurrencyCode>${ret ? `
  <cac:BillingReference>
    <cac:InvoiceDocumentReference>
      <cbc:ID>${esc(ret.originalId)}</cbc:ID>
      <cbc:UUID>${esc(ret.originalUuid)}</cbc:UUID>
      <cbc:DocumentDescription>${format6(ret.originalTotal)}</cbc:DocumentDescription>
    </cac:InvoiceDocumentReference>
  </cac:BillingReference>` : ''}
  <cac:AdditionalDocumentReference>
    <cbc:ID>ICV</cbc:ID>
    <cbc:UUID>${d.icv}</cbc:UUID>
  </cac:AdditionalDocumentReference>
  <cac:AccountingSupplierParty>
    <cac:Party>
      <cac:PostalAddress>
        <cac:Country>
          <cbc:IdentificationCode>JO</cbc:IdentificationCode>
        </cac:Country>
      </cac:PostalAddress>
      <cac:PartyTaxScheme>
        <cbc:CompanyID>${esc(d.seller.taxNumber)}</cbc:CompanyID>
        <cac:TaxScheme>
          <cbc:ID>VAT</cbc:ID>
        </cac:TaxScheme>
      </cac:PartyTaxScheme>
      <cac:PartyLegalEntity>
        <cbc:RegistrationName>${esc(d.seller.name)}</cbc:RegistrationName>
      </cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingSupplierParty>${renderBuyer(d, t.payable)}
  <cac:SellerSupplierParty>
    <cac:Party>
      <cac:PartyIdentification>
        <cbc:ID>${esc(d.seller.incomeSourceSequence)}</cbc:ID>
      </cac:PartyIdentification>
    </cac:Party>
  </cac:SellerSupplierParty>${ret ? `
  <cac:PaymentMeans>
    <cbc:PaymentMeansCode listID="UN/ECE 4461">10</cbc:PaymentMeansCode>
    <cbc:InstructionNote>${esc(ret.reason)}</cbc:InstructionNote>
  </cac:PaymentMeans>` : ''}
  <cac:AllowanceCharge>
    <cbc:ChargeIndicator>false</cbc:ChargeIndicator>
    <cbc:AllowanceChargeReason>discount</cbc:AllowanceChargeReason>
    ${jo('Amount', t.allowance)}
  </cac:AllowanceCharge>${d.track === 'sales' ? `
  <cac:TaxTotal>
    ${jo('TaxAmount', t.tax)}${docSubtotals}
  </cac:TaxTotal>` : ''}
  <cac:LegalMonetaryTotal>
    ${jo('TaxExclusiveAmount', t.taxExclusive)}
    ${jo('TaxInclusiveAmount', t.taxInclusive)}
    ${jo('AllowanceTotalAmount', t.allowance)}${salesReturn ? `
    ${jo('PrepaidAmount', 0n)}` : ''}
    ${jo('PayableAmount', t.payable)}
  </cac:LegalMonetaryTotal>${lines.map((l) => renderLine(l, d.track, salesReturn)).join('')}
</Invoice>
`;
}

function groupByRate(lines: Line[]) {
  const groups = new Map<string, { category: TaxCategory; rate: number; taxable: bigint; tax: bigint }>();
  for (const l of lines) {
    const key = `${l.category}:${l.rate}`;
    const g = groups.get(key) ?? { category: l.category, rate: l.rate, taxable: 0n, tax: 0n };
    g.taxable += l.extension;
    g.tax += l.tax;
    groups.set(key, g);
  }
  return groups.values();
}

export function buildInvoiceXml(d: DocumentInput): { xml: string; payable: bigint } {
  const lines = computeLines(d);
  return { xml: render(d, lines), payable: totals(lines).payable };
}

/** A return of the whole invoice: every original line, same numbers, prices and categories. */
export function buildReturnXml(r: ReturnInput): { xml: string; payable: bigint } {
  if (r.reason.trim().length < 3) throw new EinvoiceError('REASON', 'A return needs a reason');
  const lines = computeLines(r.original);
  const doc: DocumentInput = { ...r.original, id: r.id, uuid: r.uuid, icv: r.icv, issueDate: r.issueDate, note: undefined };
  const originalTotal = totals(lines).payable;
  return {
    xml: render(doc, lines, { reason: r.reason.trim(), originalId: r.original.id, originalUuid: r.original.uuid, originalTotal }),
    payable: originalTotal,
  };
}

/** The request body JoFotara expects: {"invoice": "<base64 of the XML>"}. */
export const requestBody = (xml: string) => JSON.stringify({ invoice: Buffer.from(xml, 'utf8').toString('base64') });
