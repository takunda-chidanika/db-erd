import { describe, expect, it } from 'vitest';
import type { Column, Relation, Table } from '../shared/schema';
import { idBase, inferRelations } from '../src/model/inferRelations';

const col = (name: string, type = 'int(11)', extra: Partial<Column> = {}): Column => ({
  name, type, nullable: false, defaultValue: null, isPrimaryKey: false, isUnique: false, extra: '', comment: '', ...extra,
});
const pk = (name: string, type = 'int(11)') => col(name, type, { isPrimaryKey: true });
const table = (name: string, columns: Column[]): Table => ({ name, kind: 'table', engine: 'InnoDB', rowEstimate: 0, comment: '', columns, indexes: [] });

describe('idBase', () => {
  it('splits id suffixes', () => {
    expect(idBase('user_id')).toBe('user');
    expect(idBase('parentTicketId')).toBe('parent_ticket');
    expect(idBase('ClientID')).toBe('client');
    expect(idBase('id')).toBeUndefined();
    expect(idBase('paid')).toBeUndefined();
  });
});

describe('inferRelations', () => {
  const tables = [
    table('users', [pk('id'), col('name', 'varchar(50)')]),
    table('categories', [pk('id'), col('parent_id', 'int(11)', { nullable: true })]),
    table('companies', [pk('id')]),
    table('tbl_tickets', [pk('id'), col('user_id'), col('category_id'), col('company_id'), col('assigned_agent_id'), col('CustomerCode', 'varchar(20)')]),
    table('agents', [pk('id')]),
    table('customers', [pk('CustomerCode', 'varchar(20)'), col('company_name', 'varchar(100)')]),
    table('comments', [pk('id'), col('ticket_id'), col('user_id', 'varchar(36)')]),
  ];
  const rels = inferRelations(tables, []);
  const find = (from: string, c: string) => rels.find((r) => r.fromTable === from && r.fromColumns[0] === c);

  it('maps x_id to plural tables', () => {
    expect(find('tbl_tickets', 'user_id')?.toTable).toBe('users');
    expect(find('tbl_tickets', 'category_id')?.toTable).toBe('categories');
    expect(find('tbl_tickets', 'company_id')?.toTable).toBe('companies');
  });
  it('maps parent_id to its own table and keeps nullability', () => {
    expect(find('categories', 'parent_id')).toMatchObject({ toTable: 'categories', optional: true });
  });
  it('uses the last word of compound names', () => {
    expect(find('tbl_tickets', 'assigned_agent_id')?.toTable).toBe('agents');
  });
  it('finds prefixed tables (ticket_id -> tbl_tickets)', () => {
    expect(find('comments', 'ticket_id')?.toTable).toBe('tbl_tickets');
  });
  it('matches natural primary keys by name', () => {
    expect(find('tbl_tickets', 'CustomerCode')).toMatchObject({ toTable: 'customers', toColumns: ['CustomerCode'] });
  });
  it('rejects incompatible types', () => {
    expect(find('comments', 'user_id')).toBeUndefined();
  });
  it('never duplicates a real foreign key', () => {
    const real: Relation[] = [{ id: 'fk', fromTable: 'tbl_tickets', fromColumns: ['user_id'], toTable: 'users', toColumns: ['id'], inferred: false, oneToOne: false, optional: false }];
    expect(inferRelations(tables, real).some((r) => r.fromTable === 'tbl_tickets' && r.fromColumns[0] === 'user_id')).toBe(false);
  });
  it('marks every guess as inferred', () => {
    expect(rels.every((r) => r.inferred)).toBe(true);
  });
});
