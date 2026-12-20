// Helpers for excluding database-generated columns from backup restores.
// PostgreSQL rejects explicit values for GENERATED ALWAYS AS (...) columns.

async function getGeneratedColumns(client) {
  const { rows } = await client.query(
    `SELECT table_name, column_name
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND is_generated = 'ALWAYS'`
  );

  const byTable = new Map();
  for (const row of rows) {
    if (!byTable.has(row.table_name)) byTable.set(row.table_name, new Set());
    byTable.get(row.table_name).add(row.column_name);
  }
  return byTable;
}

function generatedColumnsFor(generatedByTable, table) {
  return generatedByTable?.get?.(table) || new Set();
}

async function getJsonColumns(client) {
  const { rows } = await client.query(
    `SELECT table_name, column_name
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND data_type IN ('json', 'jsonb')`
  );

  const byTable = new Map();
  for (const row of rows) {
    if (!byTable.has(row.table_name)) byTable.set(row.table_name, new Set());
    byTable.get(row.table_name).add(row.column_name);
  }
  return byTable;
}

function jsonColumnsFor(jsonByTable, table) {
  return jsonByTable?.get?.(table) || new Set();
}

function restoreValue(value, isJsonColumn) {
  if (!isJsonColumn || value === null || value === undefined) return value;
  return JSON.stringify(value);
}

module.exports = {
  getGeneratedColumns,
  generatedColumnsFor,
  getJsonColumns,
  jsonColumnsFor,
  restoreValue,
};
