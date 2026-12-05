-- ═══════════════════════════════════════════════════════════
--  Baseline Schema — qemma-services
--  وُلِّد آليًا من كتالوج PostgreSQL (scripts/dump-schema.js)
--  التاريخ: 2026-12-05T06:58:09.740Z
--  يشمل: schemas, extensions, tables, constraints, indexes,
--          functions, triggers, RLS policies, grants
-- ═══════════════════════════════════════════════════════════

SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SET check_function_bodies = false;

-- ─── Roles ───
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE "anon" NOLOGIN;
  END IF;
END
$$;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE "authenticated" NOLOGIN;
  END IF;
END
$$;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE "service_role" NOLOGIN;
  END IF;
END
$$;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qemma_app') THEN
    CREATE ROLE "qemma_app" NOLOGIN;
  END IF;
END
$$;

-- ─── Schemas ───
CREATE SCHEMA IF NOT EXISTS public;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS storage;

-- ─── Extensions ───
CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA public;

-- ─── Table: public.accounting_periods ───
CREATE TABLE "public"."accounting_periods" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "organization_id" uuid,
  "period_type" text DEFAULT 'month'::text,
  "period_start" date NOT NULL,
  "period_end" date NOT NULL,
  "fiscal_year" integer,
  "status" text DEFAULT 'open'::text,
  "opening_balance" numeric DEFAULT 0,
  "closing_balance" numeric DEFAULT 0,
  "total_sales" numeric DEFAULT 0,
  "total_purchases" numeric DEFAULT 0,
  "total_returns" numeric DEFAULT 0,
  "total_expenses" numeric DEFAULT 0,
  "total_profit" numeric DEFAULT 0,
  "total_entries" integer DEFAULT 0,
  "invoices_count" integer DEFAULT 0,
  "payments_count" integer DEFAULT 0,
  "returns_count" integer DEFAULT 0,
  "closed_at" timestamp with time zone,
  "closed_by" uuid,
  "closed_by_name" text,
  "closed_notes" text,
  "reopened_at" timestamp with time zone,
  "reopened_by" uuid,
  "reopen_reason" text,
  "locked_at" timestamp with time zone,
  "locked_by" uuid,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.admin_settings ───
CREATE TABLE "public"."admin_settings" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "key" text NOT NULL,
  "value" text,
  "description" text,
  "category" text,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.audit_log ───
CREATE TABLE "public"."audit_log" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid,
  "user_email" text,
  "action" text NOT NULL,
  "table_name" text NOT NULL,
  "record_id" uuid,
  "old_data" jsonb,
  "new_data" jsonb,
  "ip_address" text,
  "user_agent" text,
  "created_at" timestamp with time zone DEFAULT now(),
  "tenant_id" uuid
);

-- ─── Table: public.backups ───
CREATE TABLE "public"."backups" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "scope_type" text NOT NULL,
  "scope_id" uuid NOT NULL,
  "tenant_id" uuid,
  "organization_id" uuid,
  "data_compressed" text NOT NULL,
  "size_bytes" integer DEFAULT 0 NOT NULL,
  "size_compressed_bytes" integer DEFAULT 0 NOT NULL,
  "tables_count" integer DEFAULT 0,
  "records_count" integer DEFAULT 0,
  "created_by" uuid,
  "created_by_email" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "notes" text,
  "version" text DEFAULT '2.1'::text
);

-- ─── Table: public.branches ───
CREATE TABLE "public"."branches" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "organization_id" uuid NOT NULL,
  "tenant_id" uuid NOT NULL,
  "name" text NOT NULL,
  "code" text,
  "address" text,
  "phone" text,
  "is_hq" boolean DEFAULT false,
  "is_active" boolean DEFAULT true,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.categories ───
CREATE TABLE "public"."categories" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "color" text DEFAULT '#3498db'::text,
  "is_active" boolean DEFAULT true,
  "tenant_id" uuid,
  "organization_id" uuid,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.companies ───
CREATE TABLE "public"."companies" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "name" text NOT NULL,
  "phone" text,
  "email" text,
  "website" text,
  "address" text,
  "tax_id" text,
  "is_active" boolean DEFAULT true,
  "tenant_id" uuid,
  "organization_id" uuid,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.customers ───
CREATE TABLE "public"."customers" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "full_name" text NOT NULL,
  "phone" text,
  "email" text,
  "address" text,
  "balance" numeric DEFAULT 0,
  "opening_balance" numeric DEFAULT 0,
  "previous_balance" numeric DEFAULT 0,
  "total_purchases" numeric DEFAULT 0,
  "total_paid" numeric DEFAULT 0,
  "sales_rep_id" uuid,
  "tenant_id" uuid NOT NULL,
  "organization_id" uuid,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "is_active" boolean DEFAULT true,
  "deleted_at" timestamp with time zone
);

-- ─── Table: public.email_verifications ───
CREATE TABLE "public"."email_verifications" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "email" text NOT NULL,
  "token" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "verified_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now(),
  "tenant_id" uuid
);

-- ─── Table: public.employee_achievements ───
CREATE TABLE "public"."employee_achievements" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "employee_id" uuid NOT NULL,
  "tenant_id" uuid NOT NULL,
  "achievement_type" text,
  "title" text NOT NULL,
  "description" text,
  "badge" text,
  "date_achieved" date DEFAULT CURRENT_DATE,
  "created_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.employee_activity ───
CREATE TABLE "public"."employee_activity" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "employee_id" uuid NOT NULL,
  "tenant_id" uuid NOT NULL,
  "activity_type" text,
  "description" text,
  "metadata" jsonb DEFAULT '{}'::jsonb,
  "created_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.idempotency_keys ───
CREATE TABLE "public"."idempotency_keys" (
  "key" text NOT NULL,
  "user_id" uuid,
  "tenant_id" uuid,
  "endpoint" text NOT NULL,
  "response_data" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone DEFAULT (now() + '24:00:00'::interval)
);

-- ─── Table: public.inventory_log ───
CREATE TABLE "public"."inventory_log" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "organization_id" uuid,
  "product_id" uuid NOT NULL,
  "product_name" text,
  "unit_id" uuid,
  "change_amount" numeric NOT NULL,
  "previous_qty" numeric DEFAULT 0,
  "new_qty" numeric DEFAULT 0,
  "entry_type" text NOT NULL,
  "reason" text,
  "reference_id" uuid,
  "reference_number" text,
  "unit_cost" numeric DEFAULT 0,
  "total_value" numeric DEFAULT 0,
  "created_by" uuid,
  "created_by_name" text,
  "date" date DEFAULT CURRENT_DATE,
  "created_at" timestamp with time zone DEFAULT now(),
  "unit_name" text
);

-- ─── Table: public.ledger_entries ───
CREATE TABLE "public"."ledger_entries" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "organization_id" uuid,
  "account_id" uuid,
  "account_type" text NOT NULL,
  "account_category" text,
  "entry_type" text NOT NULL,
  "reference_id" uuid,
  "reference_number" text,
  "debit" numeric DEFAULT 0,
  "credit" numeric DEFAULT 0,
  "description" text,
  "entry_date" date DEFAULT CURRENT_DATE,
  "metadata" jsonb DEFAULT '{}'::jsonb,
  "tax_amount" numeric DEFAULT 0,
  "tax_rate" numeric DEFAULT 0,
  "subtotal" numeric DEFAULT 0,
  "is_locked" boolean DEFAULT false,
  "locked_at" timestamp with time zone,
  "period_id" uuid,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.loyalty_points ───
CREATE TABLE "public"."loyalty_points" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "customer_id" uuid NOT NULL,
  "tenant_id" uuid NOT NULL,
  "points" integer DEFAULT 0,
  "total_points_earned" integer DEFAULT 0,
  "total_points_redeemed" integer DEFAULT 0,
  "tier" text DEFAULT 'bronze'::text,
  "last_updated" timestamp with time zone DEFAULT now(),
  "created_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.loyalty_tiers ───
CREATE TABLE "public"."loyalty_tiers" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "name" text NOT NULL,
  "min_points" integer DEFAULT 0,
  "max_points" integer,
  "benefits" jsonb DEFAULT '[]'::jsonb,
  "multiplier" numeric DEFAULT 1,
  "created_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.loyalty_transactions ───
CREATE TABLE "public"."loyalty_transactions" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "customer_id" uuid NOT NULL,
  "tenant_id" uuid NOT NULL,
  "type" text NOT NULL,
  "points" integer NOT NULL,
  "source" text,
  "invoice_id" uuid,
  "description" text,
  "created_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.notifications ───
CREATE TABLE "public"."notifications" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "user_id" uuid,
  "tenant_id" uuid,
  "title" text NOT NULL,
  "message" text,
  "type" text DEFAULT 'info'::text,
  "link" text,
  "is_read" boolean DEFAULT false,
  "created_at" timestamp with time zone DEFAULT now(),
  "organization_id" uuid
);

-- ─── Table: public.operating_expense_entries ───
CREATE TABLE "public"."operating_expense_entries" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "organization_id" uuid,
  "expense_id" uuid,
  "employee_id" uuid,
  "worker_role" text,
  "entry_type" text DEFAULT 'other'::text NOT NULL,
  "description" text NOT NULL,
  "vendor_name" text,
  "notes" text,
  "amount" numeric(15,2) DEFAULT 0 NOT NULL,
  "paid_amount" numeric(15,2) DEFAULT 0 NOT NULL,
  "remaining" numeric(15,2) GENERATED ALWAYS AS ((amount - paid_amount)) STORED,
  "payment_status" text GENERATED ALWAYS AS (
CASE
    WHEN (paid_amount <= (0)::numeric) THEN 'pending'::text
    WHEN (paid_amount >= amount) THEN 'paid'::text
    ELSE 'partial'::text
END) STORED,
  "expense_date" date DEFAULT CURRENT_DATE NOT NULL,
  "due_date" date,
  "payment_method" text DEFAULT 'cash'::text,
  "ledger_entry_id" uuid,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "deleted_at" timestamp with time zone,
  "deleted_by" uuid
);

-- ─── Table: public.operating_expenses ───
CREATE TABLE "public"."operating_expenses" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "color" text DEFAULT '#e74c3c'::text,
  "is_active" boolean DEFAULT true,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "organization_id" uuid
);

-- ─── Table: public.organizations ───
CREATE TABLE "public"."organizations" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "name" text NOT NULL,
  "owner_id" uuid,
  "plan" text DEFAULT 'trial'::text NOT NULL,
  "max_branches" integer DEFAULT 1,
  "current_branches" integer DEFAULT 0,
  "created_by" uuid,
  "is_active" boolean DEFAULT true,
  "subscription_status" text DEFAULT 'active'::text,
  "subscription_started_at" timestamp with time zone,
  "subscription_expires_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.password_resets ───
CREATE TABLE "public"."password_resets" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "email" text NOT NULL,
  "code" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "used_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now(),
  "tenant_id" uuid
);

-- ─── Table: public.period_closing_log ───
CREATE TABLE "public"."period_closing_log" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "period_id" uuid NOT NULL,
  "action" text NOT NULL,
  "action_by" uuid,
  "action_by_name" text,
  "action_at" timestamp with time zone DEFAULT now(),
  "snapshot" jsonb DEFAULT '{}'::jsonb,
  "reason" text,
  "metadata" jsonb DEFAULT '{}'::jsonb
);

-- ─── Table: public.product_units ───
CREATE TABLE "public"."product_units" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "product_id" uuid NOT NULL,
  "unit_id" uuid NOT NULL,
  "quantity" numeric DEFAULT 0,
  "min_quantity" numeric DEFAULT 0,
  "barcode" text,
  "cost" numeric DEFAULT 0,
  "wholesale_price" numeric DEFAULT 0,
  "retail_price" numeric DEFAULT 0,
  "tenant_id" uuid,
  "organization_id" uuid,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.products ───
CREATE TABLE "public"."products" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "name" text NOT NULL,
  "category_id" uuid,
  "company_id" uuid,
  "tenant_id" uuid,
  "organization_id" uuid,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.purchase_invoice_items ───
CREATE TABLE "public"."purchase_invoice_items" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "invoice_id" uuid NOT NULL,
  "product_id" uuid,
  "product_name" text,
  "quantity" numeric DEFAULT 0 NOT NULL,
  "cost" numeric DEFAULT 0,
  "discount" numeric DEFAULT 0,
  "total" numeric DEFAULT 0,
  "unit_id" uuid,
  "unit_name" text,
  "tenant_id" uuid,
  "organization_id" uuid,
  "created_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.purchase_invoices ───
CREATE TABLE "public"."purchase_invoices" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "invoice_number" text NOT NULL,
  "supplier_id" uuid,
  "supplier_name" text,
  "supplier_phone" text,
  "subtotal" numeric DEFAULT 0,
  "discount" numeric DEFAULT 0,
  "tax" numeric DEFAULT 0,
  "total" numeric DEFAULT 0,
  "paid" numeric DEFAULT 0,
  "remaining" numeric DEFAULT 0,
  "status" text DEFAULT 'pending'::text,
  "date" date DEFAULT CURRENT_DATE,
  "notes" text,
  "tenant_id" uuid NOT NULL,
  "organization_id" uuid,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "previous_balance" numeric DEFAULT 0
);

-- ─── Table: public.refresh_tokens ───
CREATE TABLE "public"."refresh_tokens" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "token" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now(),
  "revoked_at" timestamp with time zone,
  "user_agent" text,
  "ip_address" text
);

-- ─── Table: public.return_items ───
CREATE TABLE "public"."return_items" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "return_id" uuid NOT NULL,
  "product_id" uuid,
  "product_name" text,
  "quantity" numeric DEFAULT 0 NOT NULL,
  "price" numeric DEFAULT 0,
  "total" numeric DEFAULT 0,
  "reason" text,
  "unit_id" uuid,
  "tenant_id" uuid,
  "organization_id" uuid,
  "created_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.returns ───
CREATE TABLE "public"."returns" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "return_number" text NOT NULL,
  "type" text DEFAULT 'sales_return'::text NOT NULL,
  "invoice_id" uuid,
  "purchase_invoice_id" uuid,
  "customer_id" uuid,
  "supplier_id" uuid,
  "customer_name" text,
  "supplier_name" text,
  "subtotal" numeric DEFAULT 0,
  "discount" numeric DEFAULT 0,
  "tax" numeric DEFAULT 0,
  "total" numeric DEFAULT 0,
  "reason" text,
  "status" text DEFAULT 'pending'::text,
  "date" date DEFAULT CURRENT_DATE,
  "notes" text,
  "tenant_id" uuid NOT NULL,
  "organization_id" uuid,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.sales_invoice_items ───
CREATE TABLE "public"."sales_invoice_items" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "invoice_id" uuid NOT NULL,
  "product_id" uuid,
  "product_name" text,
  "quantity" numeric DEFAULT 0 NOT NULL,
  "price" numeric DEFAULT 0,
  "discount" numeric DEFAULT 0,
  "total" numeric DEFAULT 0,
  "unit_id" uuid,
  "unit_name" text,
  "tenant_id" uuid,
  "organization_id" uuid,
  "created_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.sales_invoices ───
CREATE TABLE "public"."sales_invoices" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "invoice_number" text NOT NULL,
  "customer_id" uuid,
  "customer_name" text,
  "customer_phone" text,
  "sales_rep_id" uuid,
  "employee_id" uuid,
  "employee_name" text,
  "price_type" text DEFAULT 'retail'::text,
  "previous_balance" numeric DEFAULT 0,
  "subtotal" numeric DEFAULT 0,
  "discount" numeric DEFAULT 0,
  "tax" numeric DEFAULT 0,
  "total" numeric DEFAULT 0,
  "paid" numeric DEFAULT 0,
  "remaining" numeric DEFAULT 0,
  "status" text DEFAULT 'pending'::text,
  "date" date DEFAULT CURRENT_DATE,
  "notes" text,
  "tenant_id" uuid NOT NULL,
  "organization_id" uuid,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.sales_reps ───
CREATE TABLE "public"."sales_reps" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "full_name" text NOT NULL,
  "phone" text,
  "email" text,
  "is_active" boolean DEFAULT true,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "organization_id" uuid
);

-- ─── Table: public.settings ───
CREATE TABLE "public"."settings" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "key" text NOT NULL,
  "value" text,
  "description" text,
  "category" text,
  "tenant_id" uuid,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.stock ───
CREATE TABLE "public"."stock" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "organization_id" uuid,
  "tenant_id" uuid NOT NULL,
  "product_id" uuid NOT NULL,
  "unit_id" uuid NOT NULL,
  "quantity" numeric DEFAULT 0,
  "min_quantity" numeric DEFAULT 0,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.suppliers ───
CREATE TABLE "public"."suppliers" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "name" text NOT NULL,
  "phone" text,
  "email" text,
  "address" text,
  "category_id" uuid,
  "balance" numeric DEFAULT 0,
  "opening_balance" numeric DEFAULT 0,
  "total_paid" numeric DEFAULT 0,
  "tenant_id" uuid NOT NULL,
  "organization_id" uuid,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "is_active" boolean DEFAULT true,
  "deleted_at" timestamp with time zone
);

-- ─── Table: public.tenants ───
CREATE TABLE "public"."tenants" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "name" text NOT NULL,
  "email" text,
  "subdomain" text,
  "phone" text,
  "address" text,
  "logo" text,
  "subscription_plan" text DEFAULT 'trial'::text,
  "subscription_status" text DEFAULT 'active'::text,
  "max_users" integer,
  "max_products" integer,
  "is_active" boolean DEFAULT true,
  "subscription_started_at" timestamp with time zone,
  "subscription_expires_at" timestamp with time zone,
  "organization_id" uuid,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.transactions ───
CREATE TABLE "public"."transactions" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "account_id" uuid,
  "account_type" text,
  "account_name" text,
  "type" text NOT NULL,
  "amount" numeric NOT NULL,
  "previous_balance" numeric DEFAULT 0,
  "new_balance" numeric DEFAULT 0,
  "date" date DEFAULT CURRENT_DATE,
  "notes" text,
  "tenant_id" uuid NOT NULL,
  "organization_id" uuid,
  "created_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.trial_signups ───
CREATE TABLE "public"."trial_signups" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "email" text NOT NULL,
  "full_name" text NOT NULL,
  "tenant_name" text,
  "phone" text,
  "trial_started_at" timestamp with time zone DEFAULT now(),
  "trial_ends_at" timestamp with time zone,
  "is_active" boolean DEFAULT true,
  "converted_to_user" boolean DEFAULT false,
  "tenant_id" uuid,
  "role" text DEFAULT 'trial_store_admin'::text,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "password_hash" text
);

-- ─── Table: public.two_factor_auth ───
CREATE TABLE "public"."two_factor_auth" (
  "user_id" uuid NOT NULL,
  "secret" text NOT NULL,
  "enabled" boolean DEFAULT false NOT NULL,
  "backup_codes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "enabled_at" timestamp with time zone,
  "disabled_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

-- ─── Table: public.units ───
CREATE TABLE "public"."units" (
  "id" uuid DEFAULT public.uuid_generate_v4() NOT NULL,
  "name" text NOT NULL,
  "symbol" text,
  "type" text DEFAULT 'count'::text,
  "conversion_factor" numeric DEFAULT 1,
  "is_base" boolean DEFAULT false,
  "is_active" boolean DEFAULT true,
  "tenant_id" uuid,
  "organization_id" uuid,
  "created_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: public.users ───
CREATE TABLE "public"."users" (
  "id" uuid NOT NULL,
  "email" text NOT NULL,
  "full_name" text,
  "username" text,
  "phone" text,
  "role" text DEFAULT 'employee'::text NOT NULL,
  "plan" text DEFAULT 'basic'::text,
  "tenant_id" uuid,
  "organization_id" uuid,
  "is_active" boolean DEFAULT true,
  "invite_status" text DEFAULT 'pending'::text,
  "invite_sent_at" timestamp with time zone,
  "invite_expires_at" timestamp with time zone,
  "last_login" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "password_hash" text
);

-- ─── Table: storage.buckets ───
CREATE TABLE "storage"."buckets" (
  "id" text NOT NULL,
  "name" text NOT NULL,
  "public" boolean DEFAULT false,
  "file_size_limit" bigint DEFAULT 52428800,
  "allowed_mime_types" text[],
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);

-- ─── Table: storage.objects ───
CREATE TABLE "storage"."objects" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "bucket_id" text NOT NULL,
  "name" text NOT NULL,
  "owner" uuid,
  "size" bigint DEFAULT 0,
  "mime_type" text,
  "metadata" jsonb DEFAULT '{}'::jsonb,
  "path" text,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);

-- ─── Constraints ───
ALTER TABLE ONLY "public"."accounting_periods" ADD CONSTRAINT "accounting_periods_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."admin_settings" ADD CONSTRAINT "admin_settings_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."audit_log" ADD CONSTRAINT "audit_log_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."backups" ADD CONSTRAINT "backups_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."backups" ADD CONSTRAINT "backups_scope_type_check" CHECK (scope_type = ANY (ARRAY['tenant'::text, 'organization'::text]));
ALTER TABLE ONLY "public"."branches" ADD CONSTRAINT "branches_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."categories" ADD CONSTRAINT "categories_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."companies" ADD CONSTRAINT "companies_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."customers" ADD CONSTRAINT "customers_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."email_verifications" ADD CONSTRAINT "email_verifications_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."email_verifications" ADD CONSTRAINT "email_verifications_token_key" UNIQUE (token);
ALTER TABLE ONLY "public"."employee_achievements" ADD CONSTRAINT "employee_achievements_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."employee_activity" ADD CONSTRAINT "employee_activity_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."idempotency_keys" ADD CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY (key);
ALTER TABLE ONLY "public"."inventory_log" ADD CONSTRAINT "inventory_log_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."ledger_entries" ADD CONSTRAINT "ledger_entries_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."loyalty_points" ADD CONSTRAINT "loyalty_points_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."loyalty_tiers" ADD CONSTRAINT "loyalty_tiers_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."notifications" ADD CONSTRAINT "notifications_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."operating_expense_entries" ADD CONSTRAINT "operating_expense_entries_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."operating_expense_entries" ADD CONSTRAINT "chk_expense_amounts" CHECK (amount >= 0::numeric AND paid_amount >= 0::numeric);
ALTER TABLE ONLY "public"."operating_expense_entries" ADD CONSTRAINT "chk_expense_entry_type" CHECK (entry_type = ANY (ARRAY['salary'::text, 'rent'::text, 'utility'::text, 'maintenance'::text, 'other'::text]));
ALTER TABLE ONLY "public"."operating_expenses" ADD CONSTRAINT "operating_expenses_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."operating_expenses" ADD CONSTRAINT "uq_expense_name_tenant" UNIQUE (tenant_id, name);
ALTER TABLE ONLY "public"."organizations" ADD CONSTRAINT "organizations_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."password_resets" ADD CONSTRAINT "password_resets_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."period_closing_log" ADD CONSTRAINT "period_closing_log_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."product_units" ADD CONSTRAINT "product_units_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."products" ADD CONSTRAINT "products_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."purchase_invoice_items" ADD CONSTRAINT "purchase_invoice_items_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."purchase_invoices" ADD CONSTRAINT "purchase_invoices_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."refresh_tokens" ADD CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."refresh_tokens" ADD CONSTRAINT "refresh_tokens_token_key" UNIQUE (token);
ALTER TABLE ONLY "public"."return_items" ADD CONSTRAINT "return_items_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."returns" ADD CONSTRAINT "returns_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."sales_invoice_items" ADD CONSTRAINT "sales_invoice_items_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."sales_invoices" ADD CONSTRAINT "sales_invoices_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."sales_reps" ADD CONSTRAINT "sales_reps_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."settings" ADD CONSTRAINT "settings_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."stock" ADD CONSTRAINT "stock_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."stock" ADD CONSTRAINT "stock_tenant_product_unit_unique" UNIQUE (tenant_id, product_id, unit_id);
ALTER TABLE ONLY "public"."stock" ADD CONSTRAINT "chk_stock_quantity_positive" CHECK (quantity >= 0::numeric);
ALTER TABLE ONLY "public"."suppliers" ADD CONSTRAINT "suppliers_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."tenants" ADD CONSTRAINT "tenants_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."transactions" ADD CONSTRAINT "transactions_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."trial_signups" ADD CONSTRAINT "trial_signups_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."two_factor_auth" ADD CONSTRAINT "two_factor_auth_pkey" PRIMARY KEY (user_id);
ALTER TABLE ONLY "public"."units" ADD CONSTRAINT "units_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."users" ADD CONSTRAINT "users_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "public"."users" ADD CONSTRAINT "users_email_key" UNIQUE (email);
ALTER TABLE ONLY "storage"."buckets" ADD CONSTRAINT "buckets_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY "storage"."objects" ADD CONSTRAINT "objects_pkey" PRIMARY KEY (id);

-- ─── Foreign Keys ───
ALTER TABLE ONLY "public"."accounting_periods" ADD CONSTRAINT "accounting_periods_closed_by_fkey" FOREIGN KEY (closed_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."accounting_periods" ADD CONSTRAINT "accounting_periods_locked_by_fkey" FOREIGN KEY (locked_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."accounting_periods" ADD CONSTRAINT "accounting_periods_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."accounting_periods" ADD CONSTRAINT "accounting_periods_reopened_by_fkey" FOREIGN KEY (reopened_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."accounting_periods" ADD CONSTRAINT "accounting_periods_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."backups" ADD CONSTRAINT "backups_created_by_fkey" FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."backups" ADD CONSTRAINT "backups_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."backups" ADD CONSTRAINT "backups_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."branches" ADD CONSTRAINT "branches_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."branches" ADD CONSTRAINT "branches_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."categories" ADD CONSTRAINT "categories_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."categories" ADD CONSTRAINT "categories_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."companies" ADD CONSTRAINT "companies_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."companies" ADD CONSTRAINT "companies_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."customers" ADD CONSTRAINT "customers_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."customers" ADD CONSTRAINT "customers_sales_rep_id_fkey" FOREIGN KEY (sales_rep_id) REFERENCES public.sales_reps(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."customers" ADD CONSTRAINT "customers_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."email_verifications" ADD CONSTRAINT "email_verifications_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."employee_achievements" ADD CONSTRAINT "employee_achievements_employee_id_fkey" FOREIGN KEY (employee_id) REFERENCES public.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."employee_achievements" ADD CONSTRAINT "employee_achievements_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."employee_activity" ADD CONSTRAINT "employee_activity_employee_id_fkey" FOREIGN KEY (employee_id) REFERENCES public.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."employee_activity" ADD CONSTRAINT "employee_activity_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."inventory_log" ADD CONSTRAINT "inventory_log_created_by_fkey" FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."inventory_log" ADD CONSTRAINT "inventory_log_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."inventory_log" ADD CONSTRAINT "inventory_log_product_id_fkey" FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."inventory_log" ADD CONSTRAINT "inventory_log_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."inventory_log" ADD CONSTRAINT "inventory_log_unit_id_fkey" FOREIGN KEY (unit_id) REFERENCES public.units(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."ledger_entries" ADD CONSTRAINT "ledger_entries_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."ledger_entries" ADD CONSTRAINT "ledger_entries_period_id_fkey" FOREIGN KEY (period_id) REFERENCES public.accounting_periods(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."ledger_entries" ADD CONSTRAINT "ledger_entries_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."loyalty_points" ADD CONSTRAINT "loyalty_points_customer_id_fkey" FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."loyalty_points" ADD CONSTRAINT "loyalty_points_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."loyalty_tiers" ADD CONSTRAINT "loyalty_tiers_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_customer_id_fkey" FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_invoice_id_fkey" FOREIGN KEY (invoice_id) REFERENCES public.sales_invoices(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."notifications" ADD CONSTRAINT "notifications_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."notifications" ADD CONSTRAINT "notifications_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."operating_expense_entries" ADD CONSTRAINT "operating_expense_entries_created_by_fkey" FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."operating_expense_entries" ADD CONSTRAINT "operating_expense_entries_deleted_by_fkey" FOREIGN KEY (deleted_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."operating_expense_entries" ADD CONSTRAINT "operating_expense_entries_employee_id_fkey" FOREIGN KEY (employee_id) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."operating_expense_entries" ADD CONSTRAINT "operating_expense_entries_expense_id_fkey" FOREIGN KEY (expense_id) REFERENCES public.operating_expenses(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."operating_expense_entries" ADD CONSTRAINT "operating_expense_entries_ledger_entry_id_fkey" FOREIGN KEY (ledger_entry_id) REFERENCES public.ledger_entries(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."operating_expense_entries" ADD CONSTRAINT "operating_expense_entries_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."operating_expense_entries" ADD CONSTRAINT "operating_expense_entries_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."operating_expenses" ADD CONSTRAINT "operating_expenses_created_by_fkey" FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."operating_expenses" ADD CONSTRAINT "operating_expenses_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."operating_expenses" ADD CONSTRAINT "operating_expenses_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."organizations" ADD CONSTRAINT "organizations_created_by_fkey" FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."organizations" ADD CONSTRAINT "organizations_owner_id_fkey" FOREIGN KEY (owner_id) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."password_resets" ADD CONSTRAINT "password_resets_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."period_closing_log" ADD CONSTRAINT "period_closing_log_action_by_fkey" FOREIGN KEY (action_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."period_closing_log" ADD CONSTRAINT "period_closing_log_period_id_fkey" FOREIGN KEY (period_id) REFERENCES public.accounting_periods(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."period_closing_log" ADD CONSTRAINT "period_closing_log_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."product_units" ADD CONSTRAINT "product_units_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."product_units" ADD CONSTRAINT "product_units_product_id_fkey" FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."product_units" ADD CONSTRAINT "product_units_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."product_units" ADD CONSTRAINT "product_units_unit_id_fkey" FOREIGN KEY (unit_id) REFERENCES public.units(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."products" ADD CONSTRAINT "products_category_id_fkey" FOREIGN KEY (category_id) REFERENCES public.categories(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."products" ADD CONSTRAINT "products_company_id_fkey" FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."products" ADD CONSTRAINT "products_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."products" ADD CONSTRAINT "products_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."purchase_invoice_items" ADD CONSTRAINT "purchase_invoice_items_invoice_id_fkey" FOREIGN KEY (invoice_id) REFERENCES public.purchase_invoices(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."purchase_invoice_items" ADD CONSTRAINT "purchase_invoice_items_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."purchase_invoice_items" ADD CONSTRAINT "purchase_invoice_items_product_id_fkey" FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."purchase_invoice_items" ADD CONSTRAINT "purchase_invoice_items_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."purchase_invoice_items" ADD CONSTRAINT "purchase_invoice_items_unit_id_fkey" FOREIGN KEY (unit_id) REFERENCES public.units(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."purchase_invoices" ADD CONSTRAINT "purchase_invoices_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."purchase_invoices" ADD CONSTRAINT "purchase_invoices_supplier_id_fkey" FOREIGN KEY (supplier_id) REFERENCES public.suppliers(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."purchase_invoices" ADD CONSTRAINT "purchase_invoices_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."return_items" ADD CONSTRAINT "return_items_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."return_items" ADD CONSTRAINT "return_items_product_id_fkey" FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."return_items" ADD CONSTRAINT "return_items_return_id_fkey" FOREIGN KEY (return_id) REFERENCES public.returns(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."return_items" ADD CONSTRAINT "return_items_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."return_items" ADD CONSTRAINT "return_items_unit_id_fkey" FOREIGN KEY (unit_id) REFERENCES public.units(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."returns" ADD CONSTRAINT "returns_customer_id_fkey" FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."returns" ADD CONSTRAINT "returns_invoice_id_fkey" FOREIGN KEY (invoice_id) REFERENCES public.sales_invoices(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."returns" ADD CONSTRAINT "returns_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."returns" ADD CONSTRAINT "returns_purchase_invoice_id_fkey" FOREIGN KEY (purchase_invoice_id) REFERENCES public.purchase_invoices(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."returns" ADD CONSTRAINT "returns_supplier_id_fkey" FOREIGN KEY (supplier_id) REFERENCES public.suppliers(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."returns" ADD CONSTRAINT "returns_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."sales_invoice_items" ADD CONSTRAINT "sales_invoice_items_invoice_id_fkey" FOREIGN KEY (invoice_id) REFERENCES public.sales_invoices(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."sales_invoice_items" ADD CONSTRAINT "sales_invoice_items_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."sales_invoice_items" ADD CONSTRAINT "sales_invoice_items_product_id_fkey" FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."sales_invoice_items" ADD CONSTRAINT "sales_invoice_items_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."sales_invoice_items" ADD CONSTRAINT "sales_invoice_items_unit_id_fkey" FOREIGN KEY (unit_id) REFERENCES public.units(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."sales_invoices" ADD CONSTRAINT "sales_invoices_customer_id_fkey" FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."sales_invoices" ADD CONSTRAINT "sales_invoices_employee_id_fkey" FOREIGN KEY (employee_id) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."sales_invoices" ADD CONSTRAINT "sales_invoices_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."sales_invoices" ADD CONSTRAINT "sales_invoices_sales_rep_id_fkey" FOREIGN KEY (sales_rep_id) REFERENCES public.sales_reps(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."sales_invoices" ADD CONSTRAINT "sales_invoices_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."sales_reps" ADD CONSTRAINT "sales_reps_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."sales_reps" ADD CONSTRAINT "sales_reps_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."settings" ADD CONSTRAINT "settings_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."stock" ADD CONSTRAINT "stock_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."stock" ADD CONSTRAINT "stock_product_id_fkey" FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."stock" ADD CONSTRAINT "stock_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."stock" ADD CONSTRAINT "stock_unit_id_fkey" FOREIGN KEY (unit_id) REFERENCES public.units(id) ON DELETE RESTRICT;
ALTER TABLE ONLY "public"."suppliers" ADD CONSTRAINT "suppliers_category_id_fkey" FOREIGN KEY (category_id) REFERENCES public.categories(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."suppliers" ADD CONSTRAINT "suppliers_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."suppliers" ADD CONSTRAINT "suppliers_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."tenants" ADD CONSTRAINT "tenants_org_fk" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."transactions" ADD CONSTRAINT "transactions_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."transactions" ADD CONSTRAINT "transactions_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."trial_signups" ADD CONSTRAINT "trial_signups_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."two_factor_auth" ADD CONSTRAINT "two_factor_auth_user_id_fkey" FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."units" ADD CONSTRAINT "units_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."units" ADD CONSTRAINT "units_tenant_id_fkey" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE ONLY "public"."users" ADD CONSTRAINT "users_org_fk" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE SET NULL;
ALTER TABLE ONLY "public"."users" ADD CONSTRAINT "users_tenant_fk" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE SET NULL;
ALTER TABLE ONLY "storage"."objects" ADD CONSTRAINT "objects_bucket_id_fkey" FOREIGN KEY (bucket_id) REFERENCES storage.buckets(id) ON DELETE CASCADE;

-- ─── Functions ───
-- auth.jwt
CREATE OR REPLACE FUNCTION auth.jwt()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  SELECT COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb;
$function$;

-- auth.role
CREATE OR REPLACE FUNCTION auth.role()
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
  SELECT COALESCE(current_setting('request.jwt.claim.role', true), 'anon');
$function$;

-- auth.uid
CREATE OR REPLACE FUNCTION auth.uid()
 RETURNS uuid
 LANGUAGE sql
 STABLE
AS $function$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
$function$;

-- public.current_actor_id
CREATE OR REPLACE FUNCTION public.current_actor_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE
AS $function$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
$function$;

-- public.get_year_month
CREATE OR REPLACE FUNCTION public.get_year_month(date_val date)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE STRICT
AS $function$
  SELECT to_char(date_val, 'YYYY-MM');
$function$;

-- public.guard_users_write
CREATE OR REPLACE FUNCTION public.guard_users_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  actor_id   uuid;
  actor      public.users%ROWTYPE;
  actor_rank integer;
  old_rank   integer;
  new_rank   integer;
BEGIN
  actor_id := public.current_actor_id();

  -- اتصال تطبيقي موثوق (pool بلا JWT) → لا تدخّل
  IF actor_id IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO actor FROM public.users WHERE id = actor_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN: unknown actor' USING ERRCODE = '42501';
  END IF;

  IF actor.role = 'developer' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  actor_rank := public.role_rank(actor.role);

  -- ═══ INSERT ═══
  IF TG_OP = 'INSERT' THEN
    new_rank := public.role_rank(NEW.role);
    IF new_rank >= actor_rank THEN
      RAISE EXCEPTION 'FORBIDDEN: cannot create a user with equal or higher role'
        USING ERRCODE = '42501';
    END IF;
    IF NOT (
      (actor.organization_id IS NOT NULL AND NEW.organization_id = actor.organization_id)
      OR (actor.tenant_id IS NOT NULL AND NEW.tenant_id = actor.tenant_id)
    ) THEN
      RAISE EXCEPTION 'FORBIDDEN: cannot create a user outside your scope'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- ═══ DELETE ═══
  IF TG_OP = 'DELETE' THEN
    old_rank := public.role_rank(OLD.role);
    IF OLD.id = actor.id THEN
      RAISE EXCEPTION 'FORBIDDEN: cannot delete your own account'
        USING ERRCODE = '42501';
    END IF;
    IF old_rank >= actor_rank THEN
      RAISE EXCEPTION 'FORBIDDEN: cannot delete a user with equal or higher role'
        USING ERRCODE = '42501';
    END IF;
    IF NOT (
      (actor.organization_id IS NOT NULL AND OLD.organization_id = actor.organization_id)
      OR (actor.tenant_id IS NOT NULL AND OLD.tenant_id = actor.tenant_id)
    ) THEN
      RAISE EXCEPTION 'FORBIDDEN: user outside your scope' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  -- ═══ UPDATE ═══
  old_rank := public.role_rank(OLD.role);
  new_rank := public.role_rank(NEW.role);

  -- تعديل الذات: يُسمح بالبيانات العادية فقط (اسم/بريد/هاتف/كلمة مرور)
  IF OLD.id = actor.id THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
       OR NEW.is_active IS DISTINCT FROM OLD.is_active THEN
      RAISE EXCEPTION 'FORBIDDEN: self privilege escalation is not allowed'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'FORBIDDEN: tenant/organization change requires developer'
      USING ERRCODE = '42501';
  END IF;

  IF new_rank >= actor_rank OR old_rank >= actor_rank THEN
    RAISE EXCEPTION 'FORBIDDEN: cannot modify a user with equal or higher role'
      USING ERRCODE = '42501';
  END IF;

  IF NOT (
    (actor.organization_id IS NOT NULL AND OLD.organization_id = actor.organization_id)
    OR (actor.tenant_id IS NOT NULL AND OLD.tenant_id = actor.tenant_id)
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN: user outside your scope' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

-- public.is_developer
CREATE OR REPLACE FUNCTION public.is_developer()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid() AND role = 'developer'
  );
$function$;

-- public.is_owner
CREATE OR REPLACE FUNCTION public.is_owner()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid()
      AND role IN ('owner', 'org_admin', 'org_accountant')
  );
$function$;

-- public.role_rank
CREATE OR REPLACE FUNCTION public.role_rank(p_role text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE p_role
    WHEN 'developer'         THEN 100
    WHEN 'owner'             THEN 90
    WHEN 'org_admin'         THEN 80
    WHEN 'org_accountant'    THEN 70
    WHEN 'store_admin'       THEN 60
    WHEN 'store_manager'     THEN 50
    WHEN 'accountant'        THEN 40
    WHEN 'inventory_manager' THEN 30
    WHEN 'employee'          THEN 20
    WHEN 'trial_store_admin' THEN 10
    ELSE 0
  END;
$function$;

-- public.user_organization_id
CREATE OR REPLACE FUNCTION public.user_organization_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
AS $function$
  SELECT organization_id FROM public.users WHERE id = auth.uid();
$function$;

-- public.user_role
CREATE OR REPLACE FUNCTION public.user_role()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
AS $function$
  SELECT role FROM public.users WHERE id = auth.uid();
$function$;

-- public.user_tenant_id
CREATE OR REPLACE FUNCTION public.user_tenant_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
AS $function$
  SELECT tenant_id FROM public.users WHERE id = auth.uid();
$function$;

-- ─── Indexes ───
CREATE INDEX idx_audit_created ON public.audit_log USING btree (created_at DESC);
CREATE INDEX idx_audit_log_tenant_created ON public.audit_log USING btree (tenant_id, created_at DESC);
CREATE INDEX idx_audit_record ON public.audit_log USING btree (record_id);
CREATE INDEX idx_audit_table ON public.audit_log USING btree (table_name);
CREATE INDEX idx_audit_user ON public.audit_log USING btree (user_id);
CREATE INDEX idx_backups_created ON public.backups USING btree (created_at DESC);
CREATE INDEX idx_branches_org ON public.branches USING btree (organization_id);
CREATE INDEX idx_branches_tenant ON public.branches USING btree (tenant_id);
CREATE INDEX idx_customers_active ON public.customers USING btree (tenant_id, is_active) WHERE (is_active = true);
CREATE INDEX idx_customers_tenant ON public.customers USING btree (tenant_id);
CREATE INDEX idx_email_verif_tenant ON public.email_verifications USING btree (tenant_id);
CREATE INDEX idx_email_verif_token ON public.email_verifications USING btree (token);
CREATE INDEX idx_email_verif_user ON public.email_verifications USING btree (user_id);
CREATE INDEX idx_idempotency_expires ON public.idempotency_keys USING btree (expires_at);
CREATE INDEX idx_inventory_log_balance ON public.inventory_log USING btree (tenant_id, product_id, unit_id, change_amount);
CREATE INDEX idx_inventory_log_product ON public.inventory_log USING btree (product_id);
CREATE INDEX idx_ledger_account ON public.ledger_entries USING btree (tenant_id, account_id, account_type);
CREATE INDEX idx_ledger_entries_period ON public.ledger_entries USING btree (period_id);
CREATE INDEX idx_ledger_entries_tenant ON public.ledger_entries USING btree (tenant_id);
CREATE INDEX idx_ledger_entry_date ON public.ledger_entries USING btree (tenant_id, entry_date);
CREATE INDEX idx_ledger_entry_type ON public.ledger_entries USING btree (tenant_id, entry_type);
CREATE INDEX idx_loyalty_points_customer ON public.loyalty_points USING btree (customer_id);
CREATE INDEX idx_loyalty_transactions_customer ON public.loyalty_transactions USING btree (customer_id);
CREATE INDEX idx_notifications_org ON public.notifications USING btree (organization_id);
CREATE INDEX idx_notifications_user ON public.notifications USING btree (user_id);
CREATE INDEX idx_expense_entries_active ON public.operating_expense_entries USING btree (tenant_id, expense_date DESC) WHERE (deleted_at IS NULL);
CREATE INDEX idx_expense_entries_employee ON public.operating_expense_entries USING btree (tenant_id, employee_id) WHERE ((employee_id IS NOT NULL) AND (deleted_at IS NULL));
CREATE INDEX idx_expense_entries_month ON public.operating_expense_entries USING btree (tenant_id, public.get_year_month(expense_date)) WHERE (deleted_at IS NULL);
CREATE INDEX idx_expense_entries_status ON public.operating_expense_entries USING btree (tenant_id, payment_status) WHERE (deleted_at IS NULL);
CREATE INDEX idx_expense_entries_type ON public.operating_expense_entries USING btree (tenant_id, entry_type) WHERE (deleted_at IS NULL);
CREATE INDEX idx_operating_expenses_org ON public.operating_expenses USING btree (organization_id);
CREATE INDEX idx_password_resets_tenant ON public.password_resets USING btree (tenant_id);
CREATE INDEX idx_reset_code ON public.password_resets USING btree (code);
CREATE INDEX idx_reset_email ON public.password_resets USING btree (email);
CREATE INDEX idx_reset_user ON public.password_resets USING btree (user_id);
CREATE INDEX idx_products_category ON public.products USING btree (category_id);
CREATE INDEX idx_products_tenant ON public.products USING btree (tenant_id);
CREATE INDEX idx_purchase_items_invoice ON public.purchase_invoice_items USING btree (invoice_id);
CREATE INDEX idx_purchase_invoices_supplier ON public.purchase_invoices USING btree (supplier_id);
CREATE INDEX idx_refresh_expires ON public.refresh_tokens USING btree (expires_at);
CREATE INDEX idx_refresh_token ON public.refresh_tokens USING btree (token);
CREATE INDEX idx_refresh_user ON public.refresh_tokens USING btree (user_id);
CREATE INDEX idx_return_items_return ON public.return_items USING btree (return_id);
CREATE INDEX idx_returns_tenant ON public.returns USING btree (tenant_id);
CREATE INDEX idx_sales_items_invoice ON public.sales_invoice_items USING btree (invoice_id);
CREATE INDEX idx_sales_invoices_customer ON public.sales_invoices USING btree (customer_id);
CREATE INDEX idx_sales_invoices_date ON public.sales_invoices USING btree (date);
CREATE INDEX idx_sales_invoices_tenant ON public.sales_invoices USING btree (tenant_id);
CREATE INDEX idx_sales_reps_organization ON public.sales_reps USING btree (organization_id);
CREATE INDEX idx_stock_product ON public.stock USING btree (product_id);
CREATE INDEX idx_stock_tenant ON public.stock USING btree (tenant_id);
CREATE INDEX idx_suppliers_active ON public.suppliers USING btree (tenant_id, is_active) WHERE (is_active = true);
CREATE INDEX idx_suppliers_tenant ON public.suppliers USING btree (tenant_id);
CREATE INDEX idx_tenants_org ON public.tenants USING btree (organization_id);
CREATE INDEX idx_2fa_enabled ON public.two_factor_auth USING btree (enabled) WHERE (enabled = true);
CREATE INDEX idx_users_email ON public.users USING btree (email);
CREATE INDEX idx_users_org ON public.users USING btree (organization_id);
CREATE INDEX idx_users_tenant ON public.users USING btree (tenant_id);
CREATE INDEX idx_objects_bucket ON storage.objects USING btree (bucket_id);
CREATE INDEX idx_objects_name ON storage.objects USING btree (name);
CREATE INDEX idx_objects_owner ON storage.objects USING btree (owner);

-- ─── Triggers ───
CREATE TRIGGER users_guard_write BEFORE INSERT OR DELETE OR UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.guard_users_write();

-- ─── Row Level Security ───
ALTER TABLE "public"."accounting_periods" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."admin_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."audit_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."branches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."categories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."companies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."customers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."employee_achievements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."employee_activity" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."inventory_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."ledger_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."loyalty_points" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."loyalty_tiers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."loyalty_transactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."notifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."operating_expense_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."operating_expenses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."organizations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."period_closing_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."product_units" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."products" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."purchase_invoice_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."purchase_invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."return_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."returns" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."sales_invoice_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."sales_invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."sales_reps" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."stock" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."suppliers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."tenants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."transactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."trial_signups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."units" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."users" ENABLE ROW LEVEL SECURITY;

-- ─── Policies ───
CREATE POLICY "accounting_periods_all" ON "public"."accounting_periods" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "admin_settings_all" ON "public"."admin_settings" AS PERMISSIVE FOR ALL TO PUBLIC USING (public.is_developer());
CREATE POLICY "audit_log_insert" ON "public"."audit_log" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK ((public.is_developer() OR (tenant_id IS NULL) OR ((tenant_id IS NOT NULL) AND (tenant_id = public.user_tenant_id())) OR ((user_id IS NOT NULL) AND (user_id = auth.uid()))));
CREATE POLICY "audit_log_select" ON "public"."audit_log" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((public.is_developer() OR ((tenant_id IS NOT NULL) AND (tenant_id = public.user_tenant_id())) OR ((user_id IS NOT NULL) AND (user_id = auth.uid()))));
CREATE POLICY "branches_modify" ON "public"."branches" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (public.is_owner() AND (organization_id = public.user_organization_id()))));
CREATE POLICY "branches_select" ON "public"."branches" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((public.is_developer() OR (public.is_owner() AND (organization_id = public.user_organization_id())) OR (tenant_id = public.user_tenant_id())));
CREATE POLICY "categories_all" ON "public"."categories" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "companies_all" ON "public"."companies" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "customers_all" ON "public"."customers" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "employee_achievements_all" ON "public"."employee_achievements" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id())));
CREATE POLICY "employee_activity_all" ON "public"."employee_activity" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id())));
CREATE POLICY "inventory_log_all" ON "public"."inventory_log" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "ledger_entries_all" ON "public"."ledger_entries" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "loyalty_points_all" ON "public"."loyalty_points" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id())));
CREATE POLICY "loyalty_tiers_all" ON "public"."loyalty_tiers" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id())));
CREATE POLICY "loyalty_transactions_all" ON "public"."loyalty_transactions" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id())));
CREATE POLICY "notifications_all" ON "public"."notifications" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (user_id = auth.uid()) OR (tenant_id = public.user_tenant_id())));
CREATE POLICY "operating_expense_entries_all" ON "public"."operating_expense_entries" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "operating_expenses_all" ON "public"."operating_expenses" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id())));
CREATE POLICY "organizations_delete" ON "public"."organizations" AS PERMISSIVE FOR DELETE TO PUBLIC USING (public.is_developer());
CREATE POLICY "organizations_insert" ON "public"."organizations" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (public.is_developer());
CREATE POLICY "organizations_select" ON "public"."organizations" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((public.is_developer() OR (owner_id = auth.uid()) OR (id = public.user_organization_id())));
CREATE POLICY "organizations_update" ON "public"."organizations" AS PERMISSIVE FOR UPDATE TO PUBLIC USING ((public.is_developer() OR (owner_id = auth.uid())));
CREATE POLICY "period_closing_log_all" ON "public"."period_closing_log" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id())));
CREATE POLICY "product_units_all" ON "public"."product_units" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "products_all" ON "public"."products" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "purchase_invoice_items_all" ON "public"."purchase_invoice_items" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "purchase_invoices_all" ON "public"."purchase_invoices" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "return_items_all" ON "public"."return_items" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "returns_all" ON "public"."returns" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "sales_invoice_items_all" ON "public"."sales_invoice_items" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "sales_invoices_all" ON "public"."sales_invoices" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "sales_reps_all" ON "public"."sales_reps" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id())));
CREATE POLICY "settings_all" ON "public"."settings" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (tenant_id IS NULL)));
CREATE POLICY "stock_all" ON "public"."stock" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "suppliers_all" ON "public"."suppliers" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "tenants_delete" ON "public"."tenants" AS PERMISSIVE FOR DELETE TO PUBLIC USING (public.is_developer());
CREATE POLICY "tenants_insert" ON "public"."tenants" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (public.is_developer());
CREATE POLICY "tenants_select" ON "public"."tenants" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((public.is_developer() OR (public.is_owner() AND (organization_id = public.user_organization_id())) OR (id = public.user_tenant_id())));
CREATE POLICY "tenants_update" ON "public"."tenants" AS PERMISSIVE FOR UPDATE TO PUBLIC USING ((public.is_developer() OR (public.is_owner() AND (organization_id = public.user_organization_id()))));
CREATE POLICY "transactions_all" ON "public"."transactions" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "trial_signups_delete" ON "public"."trial_signups" AS PERMISSIVE FOR DELETE TO PUBLIC USING (public.is_developer());
CREATE POLICY "trial_signups_insert" ON "public"."trial_signups" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (true);
CREATE POLICY "trial_signups_select" ON "public"."trial_signups" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((public.is_developer() OR (email = (auth.jwt() ->> 'email'::text))));
CREATE POLICY "trial_signups_update" ON "public"."trial_signups" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (public.is_developer());
CREATE POLICY "units_all" ON "public"."units" AS PERMISSIVE FOR ALL TO PUBLIC USING ((public.is_developer() OR (tenant_id = public.user_tenant_id()) OR (organization_id = public.user_organization_id())));
CREATE POLICY "users_delete" ON "public"."users" AS PERMISSIVE FOR DELETE TO PUBLIC USING ((public.is_developer() OR ((organization_id IS NOT NULL) AND (organization_id = public.user_organization_id())) OR ((tenant_id IS NOT NULL) AND (tenant_id = public.user_tenant_id()))));
CREATE POLICY "users_insert" ON "public"."users" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK ((public.is_developer() OR ((organization_id IS NOT NULL) AND (organization_id = public.user_organization_id())) OR ((tenant_id IS NOT NULL) AND (tenant_id = public.user_tenant_id()))));
CREATE POLICY "users_select" ON "public"."users" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((public.is_developer() OR (id = auth.uid()) OR ((organization_id IS NOT NULL) AND (organization_id = public.user_organization_id())) OR ((tenant_id IS NOT NULL) AND (tenant_id = public.user_tenant_id()))));
CREATE POLICY "users_update" ON "public"."users" AS PERMISSIVE FOR UPDATE TO PUBLIC USING ((public.is_developer() OR (id = auth.uid()) OR ((organization_id IS NOT NULL) AND (organization_id = public.user_organization_id())) OR ((tenant_id IS NOT NULL) AND (tenant_id = public.user_tenant_id())))) WITH CHECK ((public.is_developer() OR (id = auth.uid()) OR ((organization_id IS NOT NULL) AND (organization_id = public.user_organization_id())) OR ((tenant_id IS NOT NULL) AND (tenant_id = public.user_tenant_id()))));

-- ─── Grants ───
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";
GRANT USAGE ON SCHEMA "public" TO "qemma_app";
GRANT USAGE ON SCHEMA "auth" TO "anon";
GRANT USAGE ON SCHEMA "auth" TO "authenticated";
GRANT USAGE ON SCHEMA "auth" TO "service_role";
GRANT USAGE ON SCHEMA "auth" TO "qemma_app";
GRANT USAGE ON SCHEMA "storage" TO "anon";
GRANT USAGE ON SCHEMA "storage" TO "authenticated";
GRANT USAGE ON SCHEMA "storage" TO "service_role";
GRANT USAGE ON SCHEMA "storage" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."accounting_periods" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."accounting_periods" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."accounting_periods" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."accounting_periods" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."admin_settings" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."admin_settings" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."admin_settings" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."admin_settings" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."audit_log" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."audit_log" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."audit_log" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."audit_log" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."backups" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."backups" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."backups" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."backups" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."branches" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."branches" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."branches" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."branches" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."categories" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."categories" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."categories" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."categories" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."companies" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."companies" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."companies" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."companies" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."customers" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."customers" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."customers" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."customers" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."email_verifications" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."email_verifications" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."email_verifications" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."email_verifications" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."employee_achievements" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."employee_achievements" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."employee_achievements" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."employee_achievements" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."employee_activity" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."employee_activity" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."employee_activity" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."employee_activity" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."idempotency_keys" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."idempotency_keys" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."idempotency_keys" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."idempotency_keys" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."inventory_log" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."inventory_log" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."inventory_log" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."inventory_log" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."ledger_entries" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."ledger_entries" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."ledger_entries" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."ledger_entries" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_points" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_points" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_points" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_points" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_tiers" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_tiers" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_tiers" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_tiers" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_transactions" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_transactions" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_transactions" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_transactions" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."notifications" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."notifications" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."notifications" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."notifications" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."operating_expense_entries" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."operating_expense_entries" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."operating_expense_entries" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."operating_expense_entries" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."operating_expenses" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."operating_expenses" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."operating_expenses" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."operating_expenses" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."organizations" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."organizations" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."organizations" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."organizations" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."password_resets" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."password_resets" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."password_resets" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."password_resets" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."period_closing_log" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."period_closing_log" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."period_closing_log" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."period_closing_log" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."product_units" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."product_units" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."product_units" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."product_units" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."products" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."products" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."products" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."products" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."purchase_invoice_items" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."purchase_invoice_items" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."purchase_invoice_items" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."purchase_invoice_items" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."purchase_invoices" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."purchase_invoices" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."purchase_invoices" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."purchase_invoices" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."refresh_tokens" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."refresh_tokens" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."refresh_tokens" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."refresh_tokens" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."return_items" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."return_items" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."return_items" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."return_items" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."returns" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."returns" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."returns" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."returns" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_invoice_items" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_invoice_items" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_invoice_items" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_invoice_items" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_invoices" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_invoices" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_invoices" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_invoices" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_reps" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_reps" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_reps" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_reps" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."settings" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."settings" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."settings" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."settings" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."stock" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."stock" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."stock" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."stock" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."suppliers" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."suppliers" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."suppliers" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."suppliers" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."tenants" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."tenants" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."tenants" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."tenants" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."transactions" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."transactions" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."transactions" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."transactions" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."trial_signups" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."trial_signups" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."trial_signups" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."trial_signups" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."two_factor_auth" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."two_factor_auth" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."two_factor_auth" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."two_factor_auth" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."units" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."units" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."units" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."units" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."users" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."users" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."users" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."users" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "storage"."buckets" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "storage"."buckets" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "storage"."buckets" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "storage"."buckets" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "storage"."objects" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "storage"."objects" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "storage"."objects" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "storage"."objects" TO "service_role";

-- ─── Done ───
