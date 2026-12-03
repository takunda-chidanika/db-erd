# Changelog

## 0.2.0
- New DB ERD icon in the Activity Bar with a Databases view: every database found in the workspace's .env files, grouped by app folder (a shared database shows under each app that uses it). Click one to open its diagram.
- View toolbar: Rescan .env files, Browse databases on a server, Add connection. Saved manual connections appear in their own group, with a remove button.
- Helpful empty states: open a folder, still scanning, or no credentials found (with Add Connection / Rescan buttons).
- Rescans automatically when .env files change.
- Status bar "DB ERD" button is always visible in a workspace; it shows the open database once a diagram is up.

## 0.1.0
- Finds MySQL/MariaDB credentials in every `.env*` file of the workspace (Laravel, vanilla PHP, prefixed, infix and URL styles) and lets you pick a database.
- Browse every database on a server, or enter a connection manually (password in VS Code secret storage).
- Interactive ER diagram: ELK layout, pan/zoom/drag, hover focus, table details.
- Real FKs plus inferred relations from column names (dashed).
- Search, table checklist, show matches, add related tables, key-columns-only mode.
- Export SVG and PNG.
- Follows the VS Code colour theme: tuned light, dark and high-contrast palettes, switching live; exports use the active theme.
