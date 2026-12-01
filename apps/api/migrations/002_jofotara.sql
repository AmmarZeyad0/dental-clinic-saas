-- JoFotara: Jordan's national e-invoicing system (نظام الفوترة الوطني الإلكتروني).
-- Each clinic is its own taxpayer with its own JoFotara credentials.

alter table clinics
  add column jofotara_enabled         boolean not null default false,
  -- 'income': not registered for sales tax (invoice type 011/021).
  -- 'sales':  registered for general sales tax (012/022).
  add column jofotara_track           text not null default 'income' check (jofotara_track in ('income', 'sales')),
  -- 'cash' (paid at the visit) or 'receivable' (on account; the patient's name is then required).
  add column jofotara_terms           text not null default 'cash' check (jofotara_terms in ('cash', 'receivable')),
  add column jofotara_tax_number      text,
  add column jofotara_seller_name     text,
  add column jofotara_income_source   text,
  add column jofotara_client_id       text,
  -- AES-256-GCM, key outside the database (DATA_ENCRYPTION_KEY). Never returned by the API.
  add column jofotara_secret_enc      text,
  -- JoFotara's invoice counter (ICV): 1, 2, 3 ... per clinic, invoices and returns together.
  add column jofotara_next_icv        int not null default 1;

-- Sales-tax category per procedure (sales track only): S = taxed at rate, Z = exempt, O = zero-rated.
alter table procedures
  add column tax_category text not null default 'Z' check (tax_category in ('S', 'Z', 'O')),
  add column tax_rate     numeric(5, 2) not null default 0
    check ((tax_category = 'S' and tax_rate in (1, 2, 3, 4, 5, 7, 8, 10, 16)) or (tax_category <> 'S' and tax_rate = 0));

-- Snapshot on each invoice line, so a later price-list change never alters an issued tax document.
alter table invoice_items
  add column line_no      int,
  add column tax_category text not null default 'Z' check (tax_category in ('S', 'Z', 'O')),
  add column tax_rate     numeric(5, 2) not null default 0;

-- One row per document sent (or to be sent) to JoFotara. This is an outbox:
-- the row is written in the same transaction as the invoice, then sent.
create table einvoices (
  id            uuid primary key default gen_random_uuid(),
  clinic_id     uuid not null references clinics(id) on delete cascade,
  invoice_id    uuid not null,
  kind          text not null check (kind in ('invoice', 'return')),
  doc_id        text not null,           -- cbc:ID
  doc_uuid      uuid not null,           -- cbc:UUID; with doc_id, the document's key at JoFotara
  icv           int not null,
  xml           text not null,           -- exactly what is (re)sent; never rebuilt once sending started
  total         numeric(12, 3) not null,
  -- pending: not sent yet; sending: request in flight; accepted: QR received;
  -- rejected: JoFotara refused it (nothing recorded); unknown: no clear answer, may be recorded;
  -- cancelled: rejected original whose invoice was voided (nothing to return).
  status        text not null default 'pending'
                check (status in ('pending', 'sending', 'accepted', 'rejected', 'unknown', 'cancelled')),
  qr            text,
  gov_uuid      text,
  errors        jsonb,
  response      text,                    -- raw answer, for support
  attempts      int not null default 0,
  last_attempt_at timestamptz,
  accepted_at   timestamptz,
  created_at    timestamptz not null default now(),
  unique (clinic_id, kind, invoice_id),
  unique (clinic_id, icv),
  foreign key (clinic_id, invoice_id) references invoices(clinic_id, id)
);
create index einvoices_open_idx on einvoices (clinic_id, status) where status in ('pending', 'sending', 'unknown', 'rejected');

alter table einvoices enable row level security;
create policy tenant_isolation on einvoices
  using (clinic_id = app_clinic_id()) with check (clinic_id = app_clinic_id());
grant select, insert, update on einvoices to clinic_app;  -- never deleted

-- Worker: clinics with documents waiting to be sent.
create or replace function worker_list_einvoice_clinics()
returns table (id uuid)
language sql stable security definer set search_path = public as $$
  select distinct e.clinic_id from einvoices e where e.status in ('pending', 'sending')
$$;
revoke all on function worker_list_einvoice_clinics() from public;
grant execute on function worker_list_einvoice_clinics() to clinic_app;
