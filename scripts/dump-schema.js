// ═══════════════════════════════════════════════
//  scripts/dump-schema.js
//  يولّد ملف SQL كاملًا لمخطط قاعدة البيانات من الكتالوج
//  (بديل pg_dump عند اختلاف إصدار الخادم — يعمل مع أي إصدار)
//
//  الاستخدام:
//    DATABASE_URL="postgres://..." node scripts/dump-schema.js migrations/000_baseline_schema.sql
// ═══════════════════════════════════════════════

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const SCHEMAS = ['public', 'auth', 'storage'];
const APP_ROLES = ['anon', 'authenticated', 'service_role', 'qemma_app'];

function clientConfig() {
  if (process.env.DATABASE_URL) {
    const url = new URL(process.env.DATABASE_URL);
    url.searchParams.delete('channel_binding');
    return {
      connectionString: url.toString(),
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 20000,
    };
  }

  return {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: false,
  };
}

const out = [];
const w = (line = '') => out.push(line);

function q(identifier) {
  return `"${String(identifier).replace(/"/g, '""')}"`;
}

function qualified(schema, name) {
  return `${q(schema)}.${q(name)}`;
}

(async () => {
  const outputPath = process.argv[2] || 'migrations/000_baseline_schema.sql';
  const client = new Client(clientConfig());

  try {
    await client.connect();
    await client.query('SET search_path TO public, auth, storage');

    const db = (await client.query('SELECT current_database() AS name')).rows[0].name;

    w('-- ═══════════════════════════════════════════════════════════');
    w(`--  Baseline Schema — ${db}`);
    w('--  وُلِّد آليًا من كتالوج PostgreSQL (scripts/dump-schema.js)');
    w(`--  التاريخ: ${new Date().toISOString()}`);
    w('--  يشمل: schemas, extensions, tables, constraints, indexes,');
    w('--          functions, triggers, RLS policies, grants');
    w('-- ═══════════════════════════════════════════════════════════');
    w('');
    w('SET client_encoding = \'UTF8\';');
    w('SET standard_conforming_strings = on;');
    w('SET check_function_bodies = false;');
    w('');

    // ─── 1) الأدوار ───
    w('-- ─── Roles ───');
    for (const role of APP_ROLES) {
      w(`DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN
    CREATE ROLE ${q(role)} NOLOGIN;
  END IF;
END
$$;`);
    }
    w('');

    // ─── 2) المخططات ───
    w('-- ─── Schemas ───');
    w('CREATE SCHEMA IF NOT EXISTS public;');
    w('CREATE SCHEMA IF NOT EXISTS auth;');
    w('CREATE SCHEMA IF NOT EXISTS storage;');
    w('');

    // ─── 3) الامتدادات ───
    const extensions = (
      await client.query(
        `SELECT extname FROM pg_extension WHERE extname <> 'plpgsql' ORDER BY extname`
      )
    ).rows;

    if (extensions.length) {
      w('-- ─── Extensions ───');
      for (const ext of extensions) {
        w(`CREATE EXTENSION IF NOT EXISTS ${q(ext.extname)} WITH SCHEMA public;`);
      }
      w('');
    }

    // ─── 4) الجداول ───
    const tables = (
      await client.query(
        `SELECT n.nspname AS schema, c.relname AS name,
                c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind = 'r' AND n.nspname = ANY($1::text[])
           AND NOT (n.nspname = 'public' AND c.relname = 'schema_migrations')
         ORDER BY n.nspname, c.relname`,
        [SCHEMAS]
      )
    ).rows;

    // تصفية اختيارية: DUMP_TABLES=table1,table2
    const onlyTables = (process.env.DUMP_TABLES || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const selectedTables = onlyTables.length
      ? tables.filter((t) => onlyTables.includes(t.name))
      : tables;

    const foreignKeys = [];
    const constraints = []; // [schema, table, name, def, type]
    const indexes = [];
    const rlsTables = [];
    const policies = [];

    for (const table of selectedTables) {
      const columns = (
        await client.query(
          `SELECT a.attname AS name,
                  format_type(a.atttypid, a.atttypmod) AS type,
                  a.attnotnull AS not_null,
                  a.attidentity AS identity,
                  a.attgenerated AS generated,
                  pg_get_expr(d.adbin, d.adrelid) AS default_expr
           FROM pg_attribute a
           JOIN pg_class c ON c.oid = a.attrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace
           LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
           WHERE n.nspname = $1 AND c.relname = $2
             AND a.attnum > 0 AND NOT a.attisdropped
           ORDER BY a.attnum`,
          [table.schema, table.name]
        )
      ).rows;

      w(`-- ─── Table: ${table.schema}.${table.name} ───`);
      w(`CREATE TABLE ${qualified(table.schema, table.name)} (`);

      const lines = columns.map((col) => {
        let line = `  ${q(col.name)} ${col.type}`;

        if (col.generated === 's') {
          // عمود محسوب
          line += ` GENERATED ALWAYS AS (${col.default_expr}) STORED`;
          return line;
        }

        if (col.identity === 'a') line += ' GENERATED ALWAYS AS IDENTITY';
        else if (col.identity === 'd') line += ' GENERATED BY DEFAULT AS IDENTITY';
        else if (col.default_expr) line += ` DEFAULT ${col.default_expr}`;

        if (col.not_null) line += ' NOT NULL';
        return line;
      });

      w(lines.join(',\n'));
      w(');');
      w('');

      const cons = (
        await client.query(
          `SELECT co.conname AS name, co.contype AS type,
                  pg_get_constraintdef(co.oid, true) AS def
           FROM pg_constraint co
           JOIN pg_class c ON c.oid = co.conrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = $1 AND c.relname = $2
             AND co.contype IN ('p', 'u', 'c', 'f', 'x')
           ORDER BY CASE co.contype
             WHEN 'p' THEN 1 WHEN 'u' THEN 2 WHEN 'c' THEN 3
             WHEN 'f' THEN 4 ELSE 5 END, co.conname`,
          [table.schema, table.name]
        )
      ).rows;

      for (const con of cons) {
        if (con.type === 'f') {
          foreignKeys.push({ table, con });
        } else {
          constraints.push({ table, con });
        }
      }

      const idx = (
        await client.query(
          `SELECT pg_get_indexdef(i.indexrelid) AS def
           FROM pg_index i
           JOIN pg_class c ON c.oid = i.indrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = $1 AND c.relname = $2
             AND NOT EXISTS (
               SELECT 1 FROM pg_constraint co WHERE co.conindid = i.indexrelid
             )
           ORDER BY 1`,
          [table.schema, table.name]
        )
      ).rows;

      for (const row of idx) indexes.push({ table, def: row.def });

      if (table.rls) rlsTables.push(table);
    }

    // ─── 5) القيود (غير المفاتيح الأجنبية) ───
    if (constraints.length) {
      w('-- ─── Constraints ───');
      for (const { table, con } of constraints) {
        w(
          `ALTER TABLE ONLY ${qualified(table.schema, table.name)} ` +
            `ADD CONSTRAINT ${q(con.name)} ${con.def};`
        );
      }
      w('');
    }

    // ─── 6) المفاتيح الأجنبية ───
    if (foreignKeys.length) {
      w('-- ─── Foreign Keys ───');
      for (const { table, con } of foreignKeys) {
        w(
          `ALTER TABLE ONLY ${qualified(table.schema, table.name)} ` +
            `ADD CONSTRAINT ${q(con.name)} ${con.def};`
        );
      }
      w('');
    }

    // ─── 7) الدوال (قبل الفهارس: قد تعتمد الفهارس على دوال) ───
    const functions = (
      await client.query(
        `SELECT n.nspname AS schema, p.proname AS name,
                pg_get_functiondef(p.oid) AS def
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = ANY($1::text[])
           AND NOT EXISTS (
             SELECT 1 FROM pg_depend d
             WHERE d.objid = p.oid AND d.deptype = 'e'
           )
         ORDER BY n.nspname, p.proname, p.oid`,
        [SCHEMAS]
      )
    ).rows;

    if (functions.length) {
      w('-- ─── Functions ───');
      for (const fn of functions) {
        const def = String(fn.def).trimEnd();
        w(`-- ${fn.schema}.${fn.name}`);
        w(def.endsWith(';') ? def : `${def};`);
        w('');
      }
    }

    // ─── 8) الفهارس ───
    if (indexes.length) {
      w('-- ─── Indexes ───');
      for (const { def } of indexes) {
        w(`${def};`);
      }
      w('');
    }

    // ─── 9) المشغّلات ───
    const triggers = (
      await client.query(
        `SELECT n.nspname AS schema, c.relname AS table_name,
                pg_get_triggerdef(t.oid, true) AS def
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE NOT t.tgisinternal AND n.nspname = ANY($1::text[])
         ORDER BY n.nspname, c.relname, t.tgname`,
        [SCHEMAS]
      )
    ).rows;

    if (triggers.length) {
      w('-- ─── Triggers ───');
      for (const trg of triggers) {
        w(trg.def + ';');
      }
      w('');
    }

    // ─── 10) RLS ───
    if (rlsTables.length) {
      w('-- ─── Row Level Security ───');
      for (const table of rlsTables) {
        w(`ALTER TABLE ${qualified(table.schema, table.name)} ENABLE ROW LEVEL SECURITY;`);
        if (table.force_rls) {
          w(`ALTER TABLE ${qualified(table.schema, table.name)} FORCE ROW LEVEL SECURITY;`);
        }
      }
      w('');
    }

    // ─── 11) السياسات ───
    const policyRows = (
      await client.query(
        `SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
         FROM pg_policies
         WHERE schemaname = ANY($1::text[])
         ORDER BY schemaname, tablename, policyname`,
        [SCHEMAS]
      )
    ).rows;

    if (policyRows.length) {
      w('-- ─── Policies ───');
      for (const p of policyRows) {
        const roleList = Array.isArray(p.roles)
          ? p.roles
          : String(p.roles || 'public')
              .replace(/[{}]/g, '')
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);

        const roles = (roleList.length ? roleList : ['public'])
          .map((r) => (r === 'public' ? 'PUBLIC' : q(r)))
          .join(', ');
        const cmd = p.cmd === 'ALL' ? 'ALL' : p.cmd;

        let stmt =
          `CREATE POLICY ${q(p.policyname)} ON ${qualified(p.schemaname, p.tablename)}` +
          ` AS ${p.permissive} FOR ${cmd} TO ${roles}`;

        if (p.qual) stmt += ` USING (${p.qual})`;
        if (p.with_check) stmt += ` WITH CHECK (${p.with_check})`;
        w(stmt + ';');
      }
      w('');
    }

    // ─── 12) الصلاحيات ───
    w('-- ─── Grants ───');
    for (const schema of SCHEMAS) {
      for (const role of APP_ROLES) {
        const ok = (
          await client.query(
            `SELECT has_schema_privilege($1, $2, 'USAGE') AS ok`,
            [role, schema]
          )
        ).rows[0].ok;
        if (ok) w(`GRANT USAGE ON SCHEMA ${q(schema)} TO ${q(role)};`);
      }
    }

    const grants = (
      await client.query(
        `SELECT table_schema, table_name, grantee,
                string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privs
         FROM information_schema.role_table_grants
         WHERE table_schema = ANY($1::text[])
           AND grantee = ANY($2::text[])
           AND NOT (table_schema = 'public' AND table_name = 'schema_migrations')
         GROUP BY 1, 2, 3
         ORDER BY 1, 2, 3`,
        [SCHEMAS, APP_ROLES]
      )
    ).rows;

    for (const g of grants) {
      w(
        `GRANT ${g.privs} ON TABLE ${qualified(g.table_schema, g.table_name)} ` +
          `TO ${q(g.grantee)};`
      );
    }
    w('');

    w('-- ─── Done ───');

    const sql = out.join('\n') + '\n';
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, sql, 'utf8');

    console.log(`✅ تم توليد ${outputPath}`);
    console.log(
      `الجداول: ${selectedTables.length} | القيود: ${constraints.length + foreignKeys.length} | ` +
        `الفهارس: ${indexes.length} | الدوال: ${functions.length} | ` +
        `المشغّلات: ${triggers.length} | السياسات: ${policyRows.length} | الصلاحيات: ${grants.length}`
    );
    console.log(`الحجم: ${(Buffer.byteLength(sql, 'utf8') / 1024).toFixed(1)} KB`);
  } catch (err) {
    console.error('❌ فشل التوليد:', err.message);
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
})();
