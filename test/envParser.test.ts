import { describe, expect, it } from 'vitest';
import { environmentOf, isSkippedEnvFile, mergeCandidates, parseEnv } from '../src/discovery/envParser';

describe('parseEnv', () => {
  it('reads Laravel-style DB_DATABASE / DB_USERNAME / DB_PASSWORD', () => {
    const [c] = parseEnv(
      'APP_NAME="My Shop"\nDB_HOST=localhost\nDB_PORT=3306\nDB_DATABASE=shop\nDB_USERNAME=root\nDB_PASSWORD=secret\nSMTP_USERNAME=x',
      'shop/.env',
    );
    expect(c).toMatchObject({ host: 'localhost', port: 3306, database: 'shop', user: 'root', password: 'secret', engine: 'mysql', supported: true });
    expect(c.sources[0]).toEqual({ file: 'shop/.env', keys: 'DB_*', environment: 'local' });
  });

  it('reads vanilla-PHP style DB_NAME / DB_USER / DB_PASS', () => {
    const [c] = parseEnv('DB_HOST=127.0.0.1\nDB_NAME=blog\nDB_USER=blog_user\nDB_PASS=p@ss', 'blog/.env');
    expect(c).toMatchObject({ host: '127.0.0.1', port: 3306, database: 'blog', user: 'blog_user', password: 'p@ss' });
  });

  it('finds a bare-prefix second database and inherits the server from DB_*', () => {
    const list = parseEnv('DB_HOST=db.local\nDB_USER=u\nDB_PASSWORD=pw\nDB_NAME=main\nANALYTICS_DATABASE=analytics', 'app/.env');
    expect(list.map((c) => c.database).sort()).toEqual(['analytics', 'main']);
    const an = list.find((c) => c.database === 'analytics')!;
    expect(an).toMatchObject({ host: 'db.local', user: 'u', password: 'pw' });
    expect(an.sources[0].keys).toBe('ANALYTICS_*');
  });

  it('defaults to root with an empty password when only a database is named', () => {
    const [c] = parseEnv('ANALYTICS_DATABASE=analytics', 'app/.env');
    expect(c).toMatchObject({ host: 'localhost', user: 'root', password: '', defaultedCredentials: true });
  });

  it('handles prefixed (LEGACY_DB_*) and infix (DB_REPORTS_*) groups', () => {
    const list = parseEnv(
      'DB_HOST=h\nDB_DATABASE=app\nDB_USERNAME=u\nLEGACY_DB_HOST=old\nLEGACY_DB_NAME=legacy\nDB_REPORTS_DATABASE=reports\nDB_REPORTS_USER=r',
      '.env',
    );
    const by = Object.fromEntries(list.map((c) => [c.database, c]));
    expect(by.legacy).toMatchObject({ host: 'old', user: 'u' });
    expect(by.reports).toMatchObject({ host: 'h', user: 'r' });
  });

  it('parses DATABASE_URL', () => {
    // URL assembled from parts so secret scanners don't mistake the fixture for a real credential.
    const fakePw = ['not', 'a', 'real', 'pw'].join('-') + '%40x';
    const [c] = parseEnv(`DATABASE_URL="mysql://me:${fakePw}@db.example.com:3307/shop"`, '.env');
    expect(c).toMatchObject({ host: 'db.example.com', port: 3307, database: 'shop', user: 'me', password: 'not-a-real-pw@x', engine: 'mysql' });
  });

  it('marks non-MySQL engines unsupported and skips sqlite', () => {
    const [pg] = parseEnv('DB_CONNECTION=pgsql\nDB_HOST=h\nDB_DATABASE=app\nDB_USERNAME=u', '.env');
    expect(pg).toMatchObject({ engine: 'postgres', supported: false, port: 5432 });
    expect(parseEnv('DB_CONNECTION=sqlite\nDB_DATABASE=/tmp/x.sqlite', '.env')).toEqual([]);
  });

  it('ignores Redis / cache numeric "databases" and empty values', () => {
    expect(parseEnv('REDIS_DB=0\nCACHE_DB=1\nDB_DATABASE=', '.env')).toEqual([]);
  });

  it('skips template placeholders like CHANGE_ME', () => {
    expect(parseEnv('DB_HOST=localhost\nDB_NAME=CHANGE_ME\nDB_USER=CHANGE_ME\nDB_PASS=CHANGE_ME', '.env.production')).toEqual([]);
    expect(parseEnv('DB_NAME=real_db\nDB_USER=your_username', '.env')).toEqual([]);
  });

  it('expands ${VAR} references', () => {
    const [c] = parseEnv('BASE=acme\nDB_DATABASE=${BASE}_hr\nDB_USER=u', '.env');
    expect(c.database).toBe('acme_hr');
  });

  it('tags the environment from the file name', () => {
    const [c] = parseEnv('DB_NAME=x\nDB_USER=u', 'app/.env.staging');
    expect(c.environment).toBe('staging');
  });
});

describe('environmentOf / isSkippedEnvFile', () => {
  it('maps file names', () => {
    expect(environmentOf('a/b/.env')).toBe('local');
    expect(environmentOf('.env.local')).toBe('local');
    expect(environmentOf('.env.prod')).toBe('production');
    expect(environmentOf('.env.production')).toBe('production');
    expect(environmentOf('.env.staging')).toBe('staging');
  });
  it('skips example files', () => {
    const skip = ['example', 'sample'];
    expect(isSkippedEnvFile('x/.env.example', skip)).toBe(true);
    expect(isSkippedEnvFile('x/.env', skip)).toBe(false);
    expect(isSkippedEnvFile('x/.env.staging', skip)).toBe(false);
    expect(isSkippedEnvFile('x/env.php', skip)).toBe(true);
  });
});

describe('mergeCandidates', () => {
  it('merges the same database found in several files, local first', () => {
    const a = parseEnv('DB_HOST=127.0.0.1\nDB_NAME=hr\nDB_USER=root', 'api/.env.staging');
    const b = parseEnv('DB_HOST=localhost\nDB_NAME=hr\nDB_USER=root\nDB_PASS=x', 'api/.env');
    const merged = mergeCandidates([...a, ...b]);
    expect(merged).toHaveLength(1);
    expect(merged[0].sources.map((s) => s.file)).toEqual(['api/.env', 'api/.env.staging']);
    expect(merged[0].password).toBe('x');
  });
});
