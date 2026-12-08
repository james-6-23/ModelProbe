#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function main() {
  const args = process.argv.slice(2);
  const value = (flag) => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : undefined;
  };

  const version = value('--version');
  const output = value('--output');
  const thumbprint = value('--windows-thumbprint');
  const macIdentity = value('--macos-identity');
  const hasUpdaterKey =
    args.includes('--updater-artifacts') ||
    Boolean(process.env.TAURI_SIGNING_PRIVATE_KEY?.trim());

  if (!version || !output) {
    throw new Error(
      'Usage: tauri-config.mjs --version <X.Y.Z> --output <path> [--windows-thumbprint <hex>] [--macos-identity <id>] [--updater-artifacts]',
    );
  }

  const prodConf = JSON.parse(
    readFileSync(resolve('src-tauri/tauri.production.conf.json'), 'utf8'),
  );

  const merged = {
    ...prodConf,
    version,
    build: {
      ...(prodConf.build ?? {}),
      // Frontend dist/ is pre-built and verified once in release-prepare.yml
      beforeBuildCommand: '',
    },
    bundle: {
      ...(prodConf.bundle ?? {}),
      ...(hasUpdaterKey ? { createUpdaterArtifacts: true } : {}),
    },
  };

  if (macIdentity) {
    merged.bundle.macOS = {
      ...(merged.bundle.macOS ?? {}),
      signingIdentity: macIdentity,
      hardenedRuntime: macIdentity !== '-',
    };
  }

  if (thumbprint) {
    merged.bundle.windows = {
      ...(merged.bundle.windows ?? {}),
      certificateThumbprint: thumbprint,
      digestAlgorithm: 'sha256',
      timestampUrl: 'http://timestamp.digicert.com',
    };
  }

  const outPath = resolve(output);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  console.log(`Wrote release Tauri config (${version}) -> ${outPath}`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
