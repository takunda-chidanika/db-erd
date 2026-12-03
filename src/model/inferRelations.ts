import type { Column, Relation, Table } from '../../shared/schema';

/**
 * Guesses relationships the database does not declare (common in MyISAM / legacy PHP schemas).
 *
 * Rules, applied only to columns no real FK already covers:
 *  1. `<x>_id` / `<x>Id` / `<x>ID`  ->  table x, xs, xes, x(y->ies), or a unique `<prefix>_x...` table,
 *     whose single-column primary key has a compatible type.
 *     `parent_id` points at its own table.
 *  2. A column named exactly like another table's single-column primary key
 *     (e.g. `CustomerCode`) points at that table, when the name is not a generic `id`
 *     and exactly one table owns that key.
 */
export function inferRelations(tables: Table[], real: Relation[]): Relation[] {
  const byLower = new Map(tables.map((t) => [t.name.toLowerCase(), t]));
  const covered = new Set<string>();
  for (const r of real) for (const c of r.fromColumns) covered.add(`${r.fromTable}.${c}`);

  const singlePk = (t: Table): Column | undefined => {
    const pks = t.columns.filter((c) => c.isPrimaryKey);
    return pks.length === 1 ? pks[0] : undefined;
  };

  const pkOwners = new Map<string, Table[]>();
  for (const t of tables) {
    const pk = singlePk(t);
    if (!pk || pk.name.toLowerCase() === 'id') continue;
    const k = pk.name.toLowerCase();
    pkOwners.set(k, [...(pkOwners.get(k) ?? []), t]);
  }

  const out: Relation[] = [];
  const add = (from: Table, col: Column, to: Table, toCol: Column) => {
    if (!typesCompatible(col.type, toCol.type)) return;
    out.push({
      id: `inferred:${from.name}.${col.name}`,
      fromTable: from.name,
      fromColumns: [col.name],
      toTable: to.name,
      toColumns: [toCol.name],
      inferred: true,
      oneToOne: col.isUnique || (col.isPrimaryKey && singlePk(from) === col),
      optional: col.nullable,
    });
  };

  for (const t of tables) {
    const ownPk = singlePk(t);
    for (const col of t.columns) {
      if (covered.has(`${t.name}.${col.name}`)) continue;
      const lower = col.name.toLowerCase();
      if (lower === 'id') continue;

      // Rule 1: suffix _id / Id.
      const base = idBase(col.name);
      if (base) {
        if (base === 'parent' && ownPk && ownPk !== col) {
          add(t, col, t, ownPk);
          continue;
        }
        const target = findTable(base, byLower, tables);
        if (target && !(target === t && ownPk === col)) {
          const pk = singlePk(target);
          if (pk) {
            add(t, col, target, pk);
            continue;
          }
        }
      }

      // Rule 2: same name as another table's natural primary key.
      if (ownPk === col) continue;
      const owners = (pkOwners.get(lower) ?? []).filter((o) => o !== t);
      if (owners.length === 1) {
        const pk = singlePk(owners[0])!;
        add(t, col, owners[0], pk);
      }
    }
  }
  return out;
}

/** "user_id" -> "user", "parentTicketId" -> "parent_ticket", "ClientID" -> "client". */
export function idBase(name: string): string | undefined {
  const m = /^(.+?)(?:_id|Id|ID|_ID)$/.exec(name);
  if (!m) return undefined;
  const snake = m[1]
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[-\s]+/g, '_')
    .toLowerCase()
    .replace(/_+$/, '');
  return snake || undefined;
}

export function pluralForms(base: string): string[] {
  const forms = [base, base + 's', base + 'es'];
  if (/[^aeiou]y$/.test(base)) forms.push(base.slice(0, -1) + 'ies');
  if (base.endsWith('person')) forms.push(base.slice(0, -6) + 'people');
  return forms;
}

function findTable(base: string, byLower: Map<string, Table>, tables: Table[]): Table | undefined {
  const forms = pluralForms(base);
  // Exact and plural names first.
  for (const f of forms) {
    const t = byLower.get(f);
    if (t) return t;
  }
  // Prefixed tables like "tbl_tickets" or "tbl_users": accept only a unique match.
  const suffixed = tables.filter((t) => forms.some((f) => t.name.toLowerCase().endsWith('_' + f)));
  if (suffixed.length === 1) return suffixed[0];
  // Last word of a compound: "assigned_agent" -> "agents".
  const last = base.split('_').pop()!;
  if (last !== base) return findTable(last, byLower, tables);
  return undefined;
}

type Family = 'int' | 'string' | 'binary' | 'uuid' | 'other';

function family(type: string): Family {
  const t = type.toLowerCase();
  if (/^(tinyint|smallint|mediumint|int|integer|bigint)/.test(t)) return 'int';
  if (/^(binary|varbinary)/.test(t)) return 'binary';
  if (/^(uuid)/.test(t)) return 'uuid';
  if (/^(char|varchar|text|tinytext|mediumtext|longtext|enum)/.test(t)) return 'string';
  return 'other';
}

export function typesCompatible(a: string, b: string): boolean {
  const fa = family(a);
  const fb = family(b);
  if (fa === fb) return true;
  // CHAR(36) <-> UUID, BINARY(16) <-> UUID are common pairs.
  const set = new Set([fa, fb]);
  return set.has('uuid') && (set.has('string') || set.has('binary'));
}
