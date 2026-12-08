#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;

export function readWorkspaceVersion(root = process.cwd()) {
  const version = readFileSync(resolve(root, 'VERSION'), 'utf8').trim();
  if (!SEMVER_RE.test(version)) {
    throw new Error(`Invalid SemVer in VERSION: "${version}"`);
  }
  return version;
}

export function checkVersionsInSync(root = process.cwd()) {
  const version = readWorkspaceVersion(root);
  const pkg = JSON.parse(
    readFileSync(resolve(root, 'package.json'), 'utf8'),
  );
  const tauriConf = JSON.parse(
    readFileSync(resolve(root, 'src-tauri/tauri.conf.json'), 'utf8'),
  );
  const cargoToml = readFileSync(resolve(root, 'Cargo.toml'), 'utf8');
  const cargoMatch = cargoToml.match(
    /\[workspace\.package\][\s\S]*?^\s*version\s*=\s*"([^"]+)"/m,
  );
  const cargoVersion = cargoMatch ? cargoMatch[1] : null;

  const mismatches = [];
  if (pkg.version !== version) {
    mismatches.push(`package.json (${pkg.version}) != VERSION (${version})`);
  }
  if (tauriConf.version !== version) {
    mismatches.push(
      `src-tauri/tauri.conf.json (${tauriConf.version}) != VERSION (${version})`,
    );
  }
  if (cargoVersion !== version) {
    mismatches.push(
      `Cargo.toml [workspace.package] (${cargoVersion}) != VERSION (${version})`,
    );
  }
  if (mismatches.length > 0) {
    throw new Error(
      `Version mismatch detected:\n  - ${mismatches.join('\n  - ')}\nRun: pnpm version:set ${version}`,
    );
  }
  return version;
}

export function setWorkspaceVersion(nextVersion, root = process.cwd()) {
  if (!SEMVER_RE.test(nextVersion)) {
    throw new Error(`Invalid SemVer version: "${nextVersion}"`);
  }

  writeFileSync(resolve(root, 'VERSION'), `${nextVersion}\n`, 'utf8');

  const pkgPath = resolve(root, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  pkg.version = nextVersion;
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');

  const tauriPath = resolve(root, 'src-tauri/tauri.conf.json');
  const tauriConf = JSON.parse(readFileSync(tauriPath, 'utf8'));
  tauriConf.version = nextVersion;
  writeFileSync(tauriPath, `${JSON.stringify(tauriConf, null, 2)}\n`, 'utf8');

  const cargoPath = resolve(root, 'Cargo.toml');
  const cargoToml = readFileSync(cargoPath, 'utf8');
  const updatedCargo = cargoToml.replace(
    /(\[workspace\.package\][\s\S]*?^\s*version\s*=\s*)"[^"]+"/m,
    `$1"${nextVersion}"`,
  );
  writeFileSync(cargoPath, updatedCargo, 'utf8');

  // Refresh workspace crate versions in Cargo.lock without touching dependency versions
  execFileSync(
    'cargo',
    ['update', '-w', 'modelprobe-core', 'modelprobe-cli', 'modelprobe-app'],
    { cwd: root, stdio: 'inherit' },
  );
}

/**
 * Resolves the tag to create on push-to-main:
 * - If `v<VERSION>` does not exist on origin/local tags yet, returns `v<VERSION>`.
 * - If `v<VERSION>` already exists (developer pushed directly to main without manually
 *   editing VERSION), automatically increments the patch number for that major.minor series.
 */
export function resolveNextReleaseTag(root = process.cwd()) {
  const baseVersion = readWorkspaceVersion(root);
  const rawTags = execFileSync('git', ['tag', '-l', 'v*'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const tagSet = new Set(rawTags);
  const desiredTag = `v${baseVersion}`;
  if (!tagSet.has(desiredTag)) {
    return { tag: desiredTag, version: baseVersion, autoBumped: false };
  }

  // If baseVersion is a pre-release like 0.2.0-beta.1, increment trailing counter or append .1
  if (baseVersion.includes('-')) {
    let idx = 1;
    const stem = baseVersion.replace(/\.\d+$/, '');
    while (tagSet.has(`v${stem}.${idx}`)) idx += 1;
    const nextVer = `${stem}.${idx}`;
    return { tag: `v${nextVer}`, version: nextVer, autoBumped: true };
  }

  const [majorStr, minorStr, patchStr] = baseVersion.split('.');
  const major = Number(majorStr);
  const minor = Number(minorStr);
  let maxPatch = Number(patchStr);
  const seriesRe = new RegExp(`^v${major}\\.${minor}\\.(\\d+)$`);
  for (const t of tagSet) {
    const m = t.match(seriesRe);
    if (m) {
      maxPatch = Math.max(maxPatch, Number(m[1]));
    }
  }
  const nextVer = `${major}.${minor}.${maxPatch + 1}`;
  return { tag: `v${nextVer}`, version: nextVer, autoBumped: true };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--check')) {
    const v = checkVersionsInSync();
    console.log(`Versions in sync: ${v}`);
    return;
  }
  if (args.includes('--set')) {
    const idx = args.indexOf('--set');
    const target = args[idx + 1];
    if (!target) {
      throw new Error('Usage: node scripts/release/version.mjs --set <X.Y.Z>');
    }
    setWorkspaceVersion(target);
    console.log(`Updated workspace version to ${target}`);
    return;
  }
  if (args.includes('--next-tag')) {
    const out = resolveNextReleaseTag();
    if (args.includes('--json')) {
      console.log(JSON.stringify(out));
    } else {
      console.log(out.tag);
    }
    return;
  }
  console.log(readWorkspaceVersion());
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
