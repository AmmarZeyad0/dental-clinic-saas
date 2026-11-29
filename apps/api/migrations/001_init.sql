-- Dental Clinic SaaS: initial schema
-- Multi-tenant: every tenant table carries clinic_id and is protected by
-- Row-Level Security. The API connects as a role that is a member of
-- clinic_app, which never owns tables and so cannot bypass RLS.

create extension if not exists pgcrypto;
create extension if not exists citext;
create extension if not exists btree_gist;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'clinic_app') then
    create role clinic_app nologin;
  end if;
end $$;

-- Tenant context helpers. The API sets these with set_config(..., true)
-- inside each transaction, so they reset automatically at commit.
create or replace function app_clinic_id() returns uuid
language sql stable as $$
  select nullif(current_setting('app.clinic_id', true), '')::uuid
$$;

create or replace function app_user_id() returns uuid
language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

-- ---------------------------------------------------------------- clinics
create table clinics (
  id                    uuid primary key default gen_random_uuid(),
  name                  text not null,
  phone                 text,
  address               text,
  timezone              text not null default 'Asia/Amman',
  currency              text not null default 'JOD',
  locale                text not null default 'ar' check (locale in ('ar', 'en')),
  day_start             time not null default '09:00',
  day_end               time not null default '21:00',
  working_days          int[] not null default '{0,1,2,3,4,6}',
  plan                  text not null default 'trial',
  subscription_status   text not null default 'trialing'
                        check (subscription_status in ('trialing', 'active', 'past_due', 'cancelled')),
  trial_ends_at         timestamptz not null default now() + interval '30 days',
  reminders_enabled     boolean not null default true,
  reminder_hours_before int not null default 24 check (reminder_hours_before between 1 and 72),
  recall_enabled        boolean not null default true,
  recall_months         int not null default 6 check (recall_months between 1 and 24),
  reminder_template     text,
  recall_template       text,
  last_recall_run_on    date,
  next_file_no          int not null default 1,
  next_invoice_no       int not null default 1,
  created_at            timestamptz not null default now()
);

-- ------------------------------------------------------------------ users
create table users (
  id                   uuid primary key default gen_random_uuid(),
  clinic_id            uuid not null references clinics(id) on delete cascade,
  email                citext not null unique,
  full_name            text not null,
  phone                text,
  role                 text not null check (role in ('owner', 'dentist', 'receptionist', 'assistant')),
  color                text not null default '#2563eb',
  password_hash        text not null,
  must_change_password boolean not null default false,
  mfa_secret           text,
  mfa_enabled          boolean not null default false,
  active               boolean not null default true,
  failed_logins        int not null default 0,
  locked_until         timestamptz,
  created_at           timestamptz not null default now(),
  unique (clinic_id, id)
);

create table sessions (
  id           uuid primary key default gen_random_uuid(),
  clinic_id    uuid not null,
  user_id      uuid not null,
  token_hash   text not null unique,
  mfa_pending  boolean not null default false,
  ip           text,
  user_agent   text,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null,
  foreign key (clinic_id, user_id) references users(clinic_id, id) on delete cascade
);
create index sessions_user_idx on sessions (user_id);

-- --------------------------------------------------------------- patients
create table patients (
  id               uuid primary key default gen_random_uuid(),
  clinic_id        uuid not null references clinics(id) on delete cascade,
  file_no          int not null,
  first_name       text not null,
  last_name        text not null,
  phone            text,
  phone2           text,
  email            text,
  gender           text check (gender in ('male', 'female')),
  date_of_birth    date,
  address          text,
  allergies        text[] not null default '{}',
  conditions       text[] not null default '{}',
  medications      text[] not null default '{}',
  alert_notes      text,
  notes            text,
  consent_given_at timestamptz,
  consent_by       uuid,
  sms_opt_out      boolean not null default false,
  last_visit_at    timestamptz,
  archived_at      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (clinic_id, id),
  unique (clinic_id, file_no)
);
create index patients_phone_idx on patients (clinic_id, phone);
create index patients_name_idx on patients (clinic_id, lower(first_name || ' ' || last_name));

-- ----------------------------------------------------------- appointments
create table appointments (
  id               uuid primary key default gen_random_uuid(),
  clinic_id        uuid not null references clinics(id) on delete cascade,
  patient_id       uuid not null,
  dentist_id       uuid not null,
  starts_at        timestamptz not null,
  ends_at          timestamptz not null,
  status           text not null default 'booked'
                   check (status in ('booked', 'confirmed', 'arrived', 'in_chair', 'completed', 'no_show', 'cancelled')),
  reason           text,
  notes            text,
  reminder_sent_at timestamptz,
  created_by       uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (clinic_id, id),
  check (ends_at > starts_at),
  foreign key (clinic_id, patient_id) references patients(clinic_id, id),
  foreign key (clinic_id, dentist_id) references users(clinic_id, id),
  -- A dentist can never be double booked. Cancelled and no-show slots are free.
  constraint appointments_no_overlap exclude using gist (
    clinic_id with =,
    dentist_id with =,
    tstzrange(starts_at, ends_at) with &&
  ) where (status not in ('cancelled', 'no_show'))
);
create index appointments_range_idx on appointments (clinic_id, starts_at);
create index appointments_patient_idx on appointments (clinic_id, patient_id);

-- ------------------------------------------------------------- procedures
create table procedures (
  id            uuid primary key default gen_random_uuid(),
  clinic_id     uuid not null references clinics(id) on delete cascade,
  code          text,
  name_en       text not null,
  name_ar       text not null,
  default_price numeric(12, 3) not null default 0 check (default_price >= 0),
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  unique (clinic_id, id)
);

-- ------------------------------------------------------------ dental chart
-- FDI numbering: permanent 11-18, 21-28, 31-38, 41-48; primary 51-55 ... 81-85.
create table tooth_conditions (
  id          uuid primary key default gen_random_uuid(),
  clinic_id   uuid not null references clinics(id) on delete cascade,
  patient_id  uuid not null,
  tooth       int not null check (
                (tooth / 10 between 1 and 4 and tooth % 10 between 1 and 8) or
                (tooth / 10 between 5 and 8 and tooth % 10 between 1 and 5)),
  surfaces    text,
  condition   text not null check (condition in (
                'caries', 'filled', 'crown', 'missing', 'root_canal', 'implant',
                'bridge', 'extraction_needed', 'fractured', 'other')),
  notes       text,
  recorded_by uuid,
  recorded_at timestamptz not null default now(),
  resolved_at timestamptz,
  foreign key (clinic_id, patient_id) references patients(clinic_id, id)
);
create index tooth_conditions_patient_idx on tooth_conditions (clinic_id, patient_id);

-- ------------------------------------------------------- treatment plans
create table treatment_plans (
  id          uuid primary key default gen_random_uuid(),
  clinic_id   uuid not null references clinics(id) on delete cascade,
  patient_id  uuid not null,
  title       text not null,
  status      text not null default 'proposed' check (status in ('proposed', 'accepted', 'rejected', 'completed')),
  notes       text,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  accepted_at timestamptz,
  unique (clinic_id, id),
  foreign key (clinic_id, patient_id) references patients(clinic_id, id)
);

-- ---------------------------------------------------------------- invoices
create table invoices (
  id          uuid primary key default gen_random_uuid(),
  clinic_id   uuid not null references clinics(id) on delete cascade,
  patient_id  uuid not null,
  number      int not null,
  status      text not null default 'issued' check (status in ('issued', 'void')),
  subtotal    numeric(12, 3) not null check (subtotal >= 0),
  discount    numeric(12, 3) not null default 0 check (discount >= 0),
  total       numeric(12, 3) not null check (total >= 0),
  notes       text,
  issued_at   timestamptz not null default now(),
  created_by  uuid,
  voided_at   timestamptz,
  void_reason text,
  unique (clinic_id, id),
  unique (clinic_id, number),
  check (total = subtotal - discount),
  foreign key (clinic_id, patient_id) references patients(clinic_id, id)
);
create index invoices_patient_idx on invoices (clinic_id, patient_id);

-- -------------------------------------------------------------- treatments
create table treatments (
  id             uuid primary key default gen_random_uuid(),
  clinic_id      uuid not null references clinics(id) on delete cascade,
  patient_id     uuid not null,
  plan_id        uuid,
  appointment_id uuid,
  dentist_id     uuid,
  procedure_id   uuid,
  description    text not null,
  tooth          int,
  surfaces       text,
  price          numeric(12, 3) not null default 0 check (price >= 0),
  discount       numeric(12, 3) not null default 0 check (discount >= 0),
  status         text not null default 'planned' check (status in ('planned', 'completed', 'cancelled')),
  notes          text,
  performed_at   timestamptz,
  invoice_id     uuid,
  created_by     uuid,
  created_at     timestamptz not null default now(),
  check (discount <= price),
  foreign key (clinic_id, patient_id) references patients(clinic_id, id),
  foreign key (clinic_id, plan_id) references treatment_plans(clinic_id, id) on delete set null (plan_id),
  foreign key (clinic_id, appointment_id) references appointments(clinic_id, id) on delete set null (appointment_id),
  foreign key (clinic_id, dentist_id) references users(clinic_id, id),
  foreign key (clinic_id, procedure_id) references procedures(clinic_id, id),
  foreign key (clinic_id, invoice_id) references invoices(clinic_id, id) on delete set null (invoice_id)
);
create index treatments_patient_idx on treatments (clinic_id, patient_id);

create table invoice_items (
  id           uuid primary key default gen_random_uuid(),
  clinic_id    uuid not null references clinics(id) on delete cascade,
  invoice_id   uuid not null,
  treatment_id uuid,
  description  text not null,
  quantity     int not null default 1 check (quantity > 0),
  unit_price   numeric(12, 3) not null check (unit_price >= 0),
  line_total   numeric(12, 3) not null check (line_total >= 0),
  foreign key (clinic_id, invoice_id) references invoices(clinic_id, id) on delete cascade
);

-- ---------------------------------------------------------------- payments
create table payments (
  id          uuid primary key default gen_random_uuid(),
  clinic_id   uuid not null references clinics(id) on delete cascade,
  patient_id  uuid not null,
  invoice_id  uuid,
  amount      numeric(12, 3) not null check (amount > 0),
  method      text not null check (method in ('cash', 'card', 'bank_transfer', 'cliq', 'other')),
  reference   text,
  notes       text,
  received_by uuid,
  received_at timestamptz not null default now(),
  voided_at   timestamptz,
  void_reason text,
  foreign key (clinic_id, patient_id) references patients(clinic_id, id),
  foreign key (clinic_id, invoice_id) references invoices(clinic_id, id)
);
create index payments_patient_idx on payments (clinic_id, patient_id);
create index payments_received_idx on payments (clinic_id, received_at);

-- ------------------------------------------------------------ clinical notes
create table clinical_notes (
  id             uuid primary key default gen_random_uuid(),
  clinic_id      uuid not null references clinics(id) on delete cascade,
  patient_id     uuid not null,
  appointment_id uuid,
  author_id      uuid,
  body           text not null,
  created_at     timestamptz not null default now(),
  foreign key (clinic_id, patient_id) references patients(clinic_id, id),
  foreign key (clinic_id, appointment_id) references appointments(clinic_id, id) on delete set null (appointment_id)
);

-- ------------------------------------------------------------------- files
create table files (
  id            uuid primary key default gen_random_uuid(),
  clinic_id     uuid not null references clinics(id) on delete cascade,
  patient_id    uuid not null,
  kind          text not null default 'other' check (kind in ('xray', 'photo', 'document', 'other')),
  original_name text not null,
  mime_type     text not null,
  size_bytes    int not null,
  storage_key   text not null,
  uploaded_by   uuid,
  created_at    timestamptz not null default now(),
  foreign key (clinic_id, patient_id) references patients(clinic_id, id)
);

-- ---------------------------------------------------------------- messages
create table messages (
  id             uuid primary key default gen_random_uuid(),
  clinic_id      uuid not null references clinics(id) on delete cascade,
  patient_id     uuid not null,
  appointment_id uuid,
  kind           text not null check (kind in ('appointment_reminder', 'recall', 'manual')),
  channel        text not null default 'sms' check (channel in ('sms', 'whatsapp')),
  to_phone       text not null,
  body           text not null,
  status         text not null default 'queued' check (status in ('queued', 'sent', 'failed', 'skipped')),
  provider_ref   text,
  error          text,
  created_at     timestamptz not null default now(),
  sent_at        timestamptz,
  foreign key (clinic_id, patient_id) references patients(clinic_id, id),
  foreign key (clinic_id, appointment_id) references appointments(clinic_id, id) on delete set null (appointment_id)
);
-- One reminder per appointment, ever. Makes the worker safe to re-run.
create unique index messages_one_reminder on messages (appointment_id) where kind = 'appointment_reminder';
create index messages_patient_idx on messages (clinic_id, patient_id, kind, created_at);

-- --------------------------------------------------------------- audit log
create table audit_log (
  id         bigint generated always as identity primary key,
  clinic_id  uuid not null references clinics(id) on delete cascade,
  user_id    uuid,
  action     text not null,
  entity     text not null,
  entity_id  uuid,
  details    jsonb,
  ip         text,
  created_at timestamptz not null default now()
);
create index audit_log_clinic_idx on audit_log (clinic_id, created_at desc);

-- ------------------------------------------------------ row-level security
alter table clinics enable row level security;
create policy tenant_isolation on clinics
  using (id = app_clinic_id()) with check (id = app_clinic_id());

do $$
declare t text;
begin
  foreach t in array array[
    'users', 'sessions', 'patients', 'appointments', 'procedures', 'tooth_conditions',
    'treatment_plans', 'invoices', 'treatments', 'invoice_items', 'payments',
    'clinical_notes', 'files', 'messages', 'audit_log'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (clinic_id = app_clinic_id()) with check (clinic_id = app_clinic_id())', t);
  end loop;
end $$;

-- ------------------------------------------------------------------ grants
grant usage on schema public to clinic_app;
grant select, insert, update, delete on all tables in schema public to clinic_app;
-- The audit log is append-only for the application.
revoke update, delete on audit_log from clinic_app;
grant usage, select on all sequences in schema public to clinic_app;

-- ------------------------------------------- cross-tenant lookups (auth only)
-- These run as the table owner, which is not subject to RLS. They return
-- only what login, session checks and the reminder worker need.
create or replace function auth_find_user(p_email citext)
returns table (id uuid, clinic_id uuid, password_hash text, mfa_enabled boolean,
               active boolean, failed_logins int, locked_until timestamptz)
language sql stable security definer set search_path = public as $$
  select u.id, u.clinic_id, u.password_hash, u.mfa_enabled, u.active, u.failed_logins, u.locked_until
  from users u where u.email = p_email
$$;

create or replace function auth_record_login(p_user uuid, p_success boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_success then
    update users set failed_logins = 0, locked_until = null where id = p_user;
  else
    update users
       set failed_logins = failed_logins + 1,
           locked_until = case when failed_logins + 1 >= 5 then now() + interval '15 minutes' else locked_until end
     where id = p_user;
  end if;
end $$;

create or replace function auth_find_session(p_token_hash text)
returns table (session_id uuid, clinic_id uuid, user_id uuid, mfa_pending boolean, expires_at timestamptz)
language sql stable security definer set search_path = public as $$
  select s.id, s.clinic_id, s.user_id, s.mfa_pending, s.expires_at
  from sessions s join users u on u.id = s.user_id
  where s.token_hash = p_token_hash and s.expires_at > now() and u.active
$$;

create or replace function auth_email_taken(p_email citext)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from users where email = p_email)
$$;

create or replace function worker_list_clinics()
returns table (id uuid)
language sql stable security definer set search_path = public as $$
  select c.id from clinics c
  where c.subscription_status in ('trialing', 'active')
    and (c.reminders_enabled or c.recall_enabled)
$$;

revoke all on function auth_find_user(citext), auth_record_login(uuid, boolean),
  auth_find_session(text), auth_email_taken(citext), worker_list_clinics() from public;
grant execute on function auth_find_user(citext), auth_record_login(uuid, boolean),
  auth_find_session(text), auth_email_taken(citext), worker_list_clinics() to clinic_app;
