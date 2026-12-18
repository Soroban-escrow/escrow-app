#!/usr/bin/env node
/**
 * Checks that the committed contract-client bindings match the deployed contract.
 *
 * CONTRACT.lock.json records the contract id, network, the SHA-256 of the deployed Wasm, and the
 * SHA-256 of the normalized bindings that were generated from it. The check fails when:
 *  - the deployed Wasm hash differs from the lock (the contract was upgraded);
 *  - the committed bindings differ from the lock (they were edited without regeneration);
 *  - regenerating the bindings from the deployed contract changes anything but formatting.
 *
 * A network or CLI failure is a warning, not a failure, so an RPC outage does not fail pull requests.
 *
 *   node scripts/bindings-check.mjs                 check against CONTRACT.lock.json
 *   node scripts/bindings-check.mjs --write-lock    record the current deployed state
 *
 * Needs the `stellar` CLI on PATH. It uses only public RPC read access; no secrets.
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const LOCK_SCHEMA = 1;

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Formatting-insensitive form of a bindings file. Comments are removed, quotes are normalised,
 * and whitespace, trailing commas and semicolons are dropped. A changed identifier, type or
 * argument still changes the result.
 */
export function normalizeBindings(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/'/g, '"')
    .replace(/,(\s*[}\])])/g, '$1')
    .replace(/;/g, '')
    .replace(/\s+/g, '')
    .trim();
}

/** Names a consumer can call or import: exported declarations and class methods. */
export function exportedNames(text) {
  const names = new Set();
  for (const match of text.matchAll(/export\s+(?:const|class|interface|type|function|enum)\s+(\w+)/g)) {
    names.add(match[1]);
  }
  for (const match of text.matchAll(/^\s{2,}(?:async\s+)?(\w+)\s*\(/gm)) {
    if (!['constructor', 'if', 'for', 'while', 'switch', 'return'].includes(match[1])) names.add(match[1]);
  }
  return names;
}

export function diffNames(before, after) {
  const added = [...after].filter((name) => !before.has(name)).sort();
  const removed = [...before].filter((name) => !after.has(name)).sort();
  return { added, removed };
}

/**
 * Pure comparison used by the CLI and by its tests.
 * @returns {{ ok: boolean, reasons: string[], changed: { added: string[], removed: string[] } }}
 */
export function compareBindings({ lock, deployedWasmSha256, committedSrc, regeneratedSrc }) {
  const reasons = [];
  if (deployedWasmSha256 !== lock.wasmSha256) reasons.push('wasm_hash_mismatch');
  if (sha256Hex(normalizeBindings(committedSrc)) !== lock.bindingsSha256) reasons.push('committed_bindings_not_locked');
  const sourceDiffers = normalizeBindings(regeneratedSrc) !== normalizeBindings(committedSrc);
  if (sourceDiffers) reasons.push('bindings_source_mismatch');
  const changed = diffNames(exportedNames(committedSrc), exportedNames(regeneratedSrc));
  return { ok: reasons.length === 0, reasons, changed };
}

function summarise(lines) {
  const text = `${lines.join('\n')}\n`;
  process.stdout.write(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
}

function runStellar(args) {
  return execFileSync(process.env.STELLAR_BIN ?? 'stellar', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function fetchDeployedWasm(lock, dir) {
  const out = join(dir, 'deployed.wasm');
  runStellar(['contract', 'fetch', '--id', lock.contractId, '--network', lock.network, '--out-file', out]);
  return sha256Hex(readFileSync(out));
}

function regenerate(lock, dir) {
  const outDir = join(dir, 'bindings');
  runStellar(['contract', 'bindings', 'typescript', '--contract-id', lock.contractId, '--network', lock.network, '--output-dir', outDir, '--overwrite']);
  return readFileSync(join(outDir, 'src', 'index.ts'), 'utf8');
}

function main(argv) {
  const root = resolve(import.meta.dirname, '..');
  const lockPath = join(root, 'CONTRACT.lock.json');
  const srcPath = join(root, 'src', 'index.ts');
  const dir = mkdtempSync(join(tmpdir(), 'bindings-check-'));

  if (argv.includes('--write-lock')) {
    const current = JSON.parse(readFileSync(lockPath, 'utf8'));
    const deployedWasmSha256 = fetchDeployedWasm(current, dir);
    const lock = {
      schema: LOCK_SCHEMA,
      contractId: current.contractId,
      network: current.network,
      wasmSha256: deployedWasmSha256,
      bindingsSha256: sha256Hex(normalizeBindings(readFileSync(srcPath, 'utf8'))),
    };
    writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
    summarise([`Wrote ${lockPath} for ${lock.contractId} on ${lock.network}.`]);
    return 0;
  }

  let lock;
  try {
    lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  } catch {
    summarise(['FAIL: CONTRACT.lock.json is missing. Run with --write-lock after generating the bindings.']);
    return 1;
  }

  let deployedWasmSha256;
  let regeneratedSrc;
  try {
    deployedWasmSha256 = fetchDeployedWasm(lock, dir);
    regeneratedSrc = regenerate(lock, dir);
  } catch (error) {
    // Network or CLI trouble is reported, but it must not fail the pull request.
    const message = error instanceof Error ? error.message.split('\n')[0] : String(error);
    console.warn(`::warning::bindings check skipped: could not reach the network (${message})`);
    summarise([`WARNING: bindings check skipped, network or CLI unavailable (${message}).`]);
    return 0;
  }

  const verdict = compareBindings({
    lock,
    deployedWasmSha256,
    committedSrc: readFileSync(srcPath, 'utf8'),
    regeneratedSrc,
  });
  const lines = [`Contract ${lock.contractId} on ${lock.network}.`];
  if (verdict.changed.added.length || verdict.changed.removed.length) {
    lines.push(`Entry points or types changed: added [${verdict.changed.added.join(', ')}], removed [${verdict.changed.removed.join(', ')}].`);
  }
  if (verdict.ok) {
    lines.push('PASS: bindings match the deployed contract.');
    summarise(lines);
    return 0;
  }
  lines.push(`FAIL: ${verdict.reasons.join(', ')}. Regenerate the bindings and run --write-lock.`);
  summarise(lines);
  return 1;
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('bindings-check.mjs')) {
  process.exitCode = main(process.argv.slice(2));
}
