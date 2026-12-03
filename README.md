# DB ERD

A VS Code extension that draws an interactive ER diagram of your project's database, using the credentials that are already in your `.env` files.

Built for multi-app workspaces where every app has its own `.env` and its own database: it finds them all and lets you pick which one to visualise.

## Features

- **Reads credentials from `.env` files.** It scans every `.env`, `.env.local`, `.env.staging`, `.env.production` and so on in the workspace. `.env.example` files and `backups/` folders are skipped. It understands:
  - `DB_HOST / DB_DATABASE / DB_USERNAME / DB_PASSWORD` (Laravel)
  - `DB_NAME / DB_USER / DB_PASS / DB_PWD` (vanilla PHP)
  - `DATABASE_*`, `MYSQL_*` (Docker)
  - second databases: `LEGACY_DB_HOST`, `DB_REPORTS_DATABASE`, or a bare `ANALYTICS_DATABASE=...`, which inherits the host, user and password from `DB_*` in the same file
  - `DATABASE_URL=mysql://USER:PASSWORD@HOST:3306/DB`
  - `${VAR}` references
  - `DB_CONNECTION`: non-MySQL engines are listed but greyed out
  - placeholders like `CHANGE_ME` are ignored
- **A picker that lists every database it finds.** If the same database appears in several files, it is listed once. Entries are grouped by environment (`local` first, then `staging` and `production`, flagged as possibly remote). Your last choice appears at the top.
- **Browse a server.** Uses credentials from any `.env` to list every database on that server.
- **Manual connections.** The password is kept in VS Code's secret storage, never in settings.
- **Read-only.** It runs `SET SESSION TRANSACTION READ ONLY` and then four `SELECT`s against `information_schema`, and nothing else.
- **Diagram.**
  - ELK auto-layout, crow's-foot notation, and PK/FK/UQ badges.
  - Shows column types and nullability, plus an estimated row count for each table.
  - Pan, zoom and drag tables.
  - Hovering a table highlights its relations. Clicking a table shows its details, indexes and links.
- **Inferred relations.** For legacy or MyISAM schemas without foreign keys, it guesses `user_id -> users.id`, `category_id -> categories`, `assigned_agent_id -> agents`, `ticket_id -> tbl_tickets`, `parent_id -> self`, and natural keys such as `CustomerCode`. Column types must be compatible. Inferred relations are drawn dashed and can be turned off.
- **Search and filter.** Search table and column names. Tick tables to show or hide them. **Matches** shows only the search hits. **+Related** adds the tables related to those shown. **Key columns only** hides the rest. Large schemas (over 150 tables) open in a focused mode.
- **Export SVG / PNG** of the visible diagram.
- **Light, dark and high-contrast** palettes that follow your VS Code colour theme and switch live. Exports use the active theme.

## Usage

1. Open a project folder that has `.env` files.
2. Click the **DB ERD** icon in the Activity Bar (left edge). The **Databases** view lists every database found, grouped by app folder:
   - local databases have a database icon
   - staging / production have a cloud icon
   - the open database has an eye icon

   Hover a database to see where its credentials came from.
3. Click a database to open its diagram.

Other ways in:
- The **DB ERD** button in the status bar.
- Command Palette: **DB ERD: Visualise Database**.
- Right-click any `.env` file in the Explorer: **Visualise DB from this .env**.

The Databases view toolbar has buttons to **Rescan .env files**, **Browse databases on a server** and **Add connection**.

## Security

The extension is read-only. It follows Workspace Trust, so it never reads `.env` files in Restricted Mode. It asks before connecting anywhere other than a local development database, and it keeps passwords out of the UI. See [SECURITY.md](SECURITY.md) for details.

## Settings

| Setting | Default | |
|---|---|---|
| `dbErd.envGlobs` | `**/.env`, `**/.env.*` | Where to look for env files |
| `dbErd.excludeGlobs` | node_modules, vendor, .git, backups | Folders to skip |
| `dbErd.skipEnvSuffixes` | example, sample, dist, template, bak | `.env.<suffix>` files to ignore |
| `dbErd.inferRelations` | `true` | Show guessed relations by default |
| `dbErd.includeViews` | `false` | Show views by default |
| `dbErd.largeSchemaThreshold` | `150` | Above this, open in focused mode |
| `dbErd.connectTimeoutMs` | `5000` | Connection timeout |
| `dbErd.confirmNonLocal` | `true` | Ask before connecting to non-local / staging / production databases |

## Development

```bash
npm install
npm test            # parser + inference unit tests
npm run compile     # bundles dist/extension.js and dist/webview.js
# F5 in VS Code -> Extension Development Host
npm run package     # typecheck + production build + db-erd-<version>.vsix
code --install-extension db-erd-0.1.0.vsix
```

The code is laid out as follows:
- `src/discovery`: finding `.env` files, parsing them, and the picker.
- `src/db`: the driver interface and the MySQL driver. Add `postgres` / `mssql` drivers here.
- `src/model/inferRelations.ts`: the FK guesses.
- `webview/`: layout, SVG rendering and export.

## License

MIT
