# Security

DB ERD reads database credentials from your `.env` files and connects to database servers, so it is built to do as little as possible with them.

## What it does and does not do

- **Read-only.** Every connection starts with `SET SESSION TRANSACTION READ ONLY`. It then runs only fixed, parameterised `SELECT`s against `information_schema`: table, column, index and foreign-key metadata. It never reads row data and never writes.
- **No local file access for servers.** The MySQL client turns off the `LOCAL_FILES` capability, so a malicious server cannot ask it to upload files from your machine (`LOAD DATA LOCAL INFILE`).
- **Workspace Trust.** In an untrusted (Restricted Mode) workspace, DB ERD does not read `.env` files at all. So a cloned repository cannot make it connect to a server the repository chooses. Connections you add by hand still work.
- **Asks before leaving your machine.** Before connecting to a database that is not on `localhost`, or whose credentials come from a staging/production `.env` file, DB ERD shows a confirmation. It asks once per database per session. The setting `dbErd.confirmNonLocal` controls this.
- **Passwords stay put.**
  - `.env` passwords are held in memory only, inside the extension host.
  - Passwords you type are stored in VS Code's secret storage (the OS keychain).
  - Passwords are never written to settings, workspace state or logs.
  - Passwords are never sent to the diagram webview or to the VS Code UI. Tree items carry only an id.
- **Webview hardening.**
  - Strict Content Security Policy: scripts run only with a per-load cryptographic nonce, and resources load only from the extension's `dist/` and `media/` folders.
  - Command URIs are disabled.
  - Every database-supplied name is HTML-escaped.
  - Messages from the webview are validated and size-limited before anything acts on them.
  - Exports are written only to the path you choose in the save dialog.
- **Bounded work.** `.env` files larger than 512 KB are skipped. Connections time out after 5 s (configurable), and each query after 30 s.

## Known limits

- Connections use the MySQL protocol without forcing TLS. For remote servers, prefer an SSH tunnel or VPN, and connect through `localhost`.
- `.env` files are read as plain text, as your application reads them. Keep them out of version control.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's **Report a vulnerability** (private security advisory) on this repository, and include steps to reproduce.
