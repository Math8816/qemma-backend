-- ═══════════════════════════════════════════════════════════
--  Baseline Schema — qemma-services
--  وُلِّد آليًا من كتالوج PostgreSQL (scripts/dump-schema.js)
--  التاريخ: 2026-12-14T23:24:32.799Z
--  يشمل: schemas, extensions, tables, constraints, indexes,
--          functions, triggers, RLS policies, grants
-- ═══════════════════════════════════════════════════════════

SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SET check_function_bodies = false;


-- ══ 000_1_tables.sql — أدوار · schemas · extensions · جداول ══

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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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


-- ─── Table: public.cash_counts ───
CREATE TABLE "public"."cash_counts" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "account_id" uuid NOT NULL,
  "book_balance" numeric(14,3) NOT NULL,
  "actual_balance" numeric(14,3) NOT NULL,
  "difference" numeric(14,3) NOT NULL,
  "reason" text,
  "counted_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);


-- ─── Table: public.cash_shifts ───
CREATE TABLE "public"."cash_shifts" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "account_id" uuid NOT NULL,
  "user_id" uuid,
  "opening_balance" numeric(14,3) DEFAULT 0 NOT NULL,
  "expected_balance" numeric(14,3),
  "actual_balance" numeric(14,3),
  "difference" numeric(14,3),
  "reason" text,
  "status" text DEFAULT 'open'::text NOT NULL,
  "opened_at" timestamp with time zone DEFAULT now() NOT NULL,
  "closed_at" timestamp with time zone
);


-- ─── Table: public.categories ───
CREATE TABLE "public"."categories" (
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "unit_name" text,
  "base_quantity" numeric,
  "conversion_factor" numeric
);


-- ─── Table: public.ledger_entries ───
CREATE TABLE "public"."ledger_entries" (
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
  "customer_id" uuid NOT NULL,
  "tenant_id" uuid NOT NULL,
  "type" text NOT NULL,
  "points" integer NOT NULL,
  "source" text,
  "invoice_id" uuid,
  "description" text,
  "created_at" timestamp with time zone DEFAULT now(),
  "invoice_number" text
);


-- ─── Table: public.notifications ───
CREATE TABLE "public"."notifications" (
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "updated_at" timestamp with time zone DEFAULT now(),
  "conversion_factor" numeric DEFAULT 1 NOT NULL
);


-- ─── Table: public.products ───
CREATE TABLE "public"."products" (
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
  "key" text NOT NULL,
  "value" text,
  "description" text,
  "category" text,
  "tenant_id" uuid,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "organization_id" uuid
);


-- ─── Table: public.stock ───
CREATE TABLE "public"."stock" (
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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


-- ─── Table: public.treasury_accounts ───
CREATE TABLE "public"."treasury_accounts" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "name" text NOT NULL,
  "type" text DEFAULT 'cash'::text NOT NULL,
  "opening_balance" numeric(14,3) DEFAULT 0 NOT NULL,
  "current_balance" numeric(14,3) DEFAULT 0 NOT NULL,
  "min_balance" numeric(14,3) DEFAULT 0 NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "notes" text,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);


-- ─── Table: public.treasury_transactions ───
CREATE TABLE "public"."treasury_transactions" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "account_id" uuid NOT NULL,
  "voucher_no" text NOT NULL,
  "type" text NOT NULL,
  "amount" numeric(14,3) NOT NULL,
  "method" text DEFAULT 'cash'::text NOT NULL,
  "party_type" text,
  "party_id" uuid,
  "party_name" text,
  "reference" text,
  "description" text,
  "txn_date" date DEFAULT CURRENT_DATE NOT NULL,
  "status" text DEFAULT 'posted'::text NOT NULL,
  "void_reason" text,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "source_type" text,
  "source_id" uuid,
  "source_key" text
);


-- ─── Table: public.treasury_transfers ───
CREATE TABLE "public"."treasury_transfers" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "from_account_id" uuid NOT NULL,
  "to_account_id" uuid NOT NULL,
  "amount" numeric(14,3) NOT NULL,
  "note" text,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);


-- ─── Table: public.trial_signups ───
CREATE TABLE "public"."trial_signups" (
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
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

