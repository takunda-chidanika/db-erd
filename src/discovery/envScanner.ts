import * as vscode from 'vscode';
import { ConnectionCandidate, isSkippedEnvFile, mergeCandidates, parseEnv } from './envParser';

export interface ScanResult {
  candidates: ConnectionCandidate[];
  filesScanned: number;
}

function config() {
  const c = vscode.workspace.getConfiguration('dbErd');
  return {
    envGlobs: c.get<string[]>('envGlobs', ['**/.env', '**/.env.*']),
    excludeGlobs: c.get<string[]>('excludeGlobs', ['**/node_modules/**', '**/vendor/**', '**/.git/**', '**/backups/**', '**/backup/**']),
    skipSuffixes: c.get<string[]>('skipEnvSuffixes', ['example', 'sample', 'dist', 'template', 'bak']),
  };
}

async function readCandidates(uri: vscode.Uri): Promise<ConnectionCandidate[]> {
  try {
    const bytes = await vscode.workspace.fs.readFile(uri);
    return parseEnv(Buffer.from(bytes).toString('utf8'), vscode.workspace.asRelativePath(uri, true));
  } catch {
    return [];
  }
}

/** Finds every .env* file in the workspace and returns de-duplicated connection candidates. */
export async function scanWorkspace(): Promise<ScanResult> {
  const { envGlobs, excludeGlobs, skipSuffixes } = config();
  const exclude = excludeGlobs.length ? `{${excludeGlobs.join(',')}}` : undefined;
  const found = new Map<string, vscode.Uri>();
  for (const glob of envGlobs) {
    for (const uri of await vscode.workspace.findFiles(glob, exclude, 2000)) found.set(uri.toString(), uri);
  }
  const files = [...found.values()].filter((u) => !isSkippedEnvFile(u.path, skipSuffixes));
  const all = (await Promise.all(files.map(readCandidates))).flat();
  return { candidates: mergeCandidates(all), filesScanned: files.length };
}

/** Candidates from a single file (Explorer context menu). Example files are not skipped here: the user chose it. */
export async function scanFile(uri: vscode.Uri): Promise<ScanResult> {
  return { candidates: mergeCandidates(await readCandidates(uri)), filesScanned: 1 };
}
