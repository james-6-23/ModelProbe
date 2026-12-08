#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  createReadStream,
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  expectedAllReleaseAssets,
  optionalSignatureAssets,
  updaterAssetForPlatform,
} from './collect-assets.mjs';

const CHECKSUMS_FILE = 'SHA256SUMS';
const UPDATER_MANIFEST_FILE = 'latest.json';

function hashFile(filePath) {
  return new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', rejectPromise);
    stream.on('end', () => resolvePromise(hash.digest('hex')));
  });
}

function formatChecksums(entries) {
  return `${entries.map(({ name, sha256 }) => `${sha256}  ${name}`).join('\n')}\n`;
}

export function buildUpdaterManifest({
  version,
  tag,
  repository,
  directory,
  notes,
}) {
  const downloadBase = `https://github.com/${repository}/releases/download/${tag}`;
  const readSig = (platform) => {
    const asset = updaterAssetForPlatform(platform, version);
    const sigPath = join(directory, `${asset}.sig`);
    if (!existsSync(sigPath)) return null;
    const sig = readFileSync(sigPath, 'utf8').trim();
    return sig ? { signature: sig, url: `${downloadBase}/${asset}` } : null;
  };

  const macEntry = readSig('macos-universal');
  const winX64Entry = readSig('windows-x64');
  const winArm64Entry = readSig('windows-arm64');
  const linuxX64Entry = readSig('linux-x64');
  const linuxArm64Entry = readSig('linux-arm64');

  const platforms = {};
  if (macEntry) {
    platforms['darwin-aarch64'] = macEntry;
    platforms['darwin-x86_64'] = macEntry;
    platforms['darwin-universal'] = macEntry;
  }
  if (winX64Entry) platforms['windows-x86_64'] = winX64Entry;
  if (winArm64Entry) platforms['windows-aarch64'] = winArm64Entry;
  if (linuxX64Entry) platforms['linux-x86_64'] = linuxX64Entry;
  if (linuxArm64Entry) platforms['linux-aarch64'] = linuxArm64Entry;

  if (Object.keys(platforms).length === 0) {
    return null;
  }

  return {
    version,
    notes,
    pub_date: new Date().toISOString(),
    platforms,
  };
}

export async function assembleRelease({
  version,
  tag,
  repository = 'james-6-23/ModelProbe',
  directory,
  notes = '',
}) {
  const expected = expectedAllReleaseAssets(version).sort();
  const optionalSigs = optionalSignatureAssets(version);
  const allowed = new Set([
    ...expected,
    ...optionalSigs,
    CHECKSUMS_FILE,
    UPDATER_MANIFEST_FILE,
  ]);
  const present = readdirSync(directory);

  for (const name of present) {
    if (!allowed.has(name)) {
      throw new Error(`Unexpected release asset in staging dir: ${name}`);
    }
  }
  const presentSet = new Set(present);
  const missing = expected.filter((name) => !presentSet.has(name));
  if (missing.length > 0) {
    throw new Error(
      `Missing expected release assets:\n  - ${missing.join('\n  - ')}`,
    );
  }

  const presentSigs = optionalSigs.filter((sig) => presentSet.has(sig)).sort();
  const filesToHash = [...expected, ...presentSigs];

  for (const name of filesToHash) {
    const st = statSync(join(directory, name));
    if (!st.isFile() || st.size === 0) {
      throw new Error(`Invalid or empty release asset: ${name}`);
    }
  }

  const extraGenerated = [];
  const updaterManifest = buildUpdaterManifest({
    version,
    tag,
    repository,
    directory,
    notes,
  });
  if (updaterManifest) {
    writeFileSync(
      join(directory, UPDATER_MANIFEST_FILE),
      `${JSON.stringify(updaterManifest, null, 2)}\n`,
      'utf8',
    );
    extraGenerated.push(UPDATER_MANIFEST_FILE);
  }

  const allChecksumTargets = [...filesToHash, ...extraGenerated].sort();
  const entries = await Promise.all(
    allChecksumTargets.map(async (name) => ({
      name,
      sha256: await hashFile(join(directory, name)),
    })),
  );
  writeFileSync(join(directory, CHECKSUMS_FILE), formatChecksums(entries));
  return [...allChecksumTargets, CHECKSUMS_FILE];
}

function collectGitChangelog(tag) {
  try {
    const allTags = execFileSync(
      'git',
      ['tag', '-l', 'v*', '--sort=-version:refname'],
      { encoding: 'utf8' },
    )
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((t) => t && t !== tag);

    const prevTag = allTags[0];
    const range = prevTag ? `${prevTag}..${tag}` : tag;
    const lines = execFileSync(
      'git',
      ['log', '--no-merges', '--format=- %s (`%h`)', range, '-n', '30'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
    if (!lines) return '';
    return `\n### What's Changed${prevTag ? ` (since \`${prevTag}\`)` : ''}\n\n${lines}\n`;
  } catch {
    return '';
  }
}

export function buildReleaseNotes(version, tag) {
  const stem = `ModelProbe-${version}`;
  const cliStem = `modelprobe-cli-${version}`;
  const changelog = collectGitChangelog(tag);

  return `### Downloads

| Platform | Desktop Package | Headless CLI |
| --- | --- | --- |
| **macOS · Universal (Apple Silicon + Intel)** | \`${stem}-macos-universal.dmg\` / \`.app.tar.gz\` | \`${cliStem}-macos-universal.tar.gz\` |
| **Windows · x86_64** | \`${stem}-windows-x64-setup.exe\` / \`.msi\` / \`-portable.zip\` | Bundled in \`-portable.zip\` |
| **Windows · ARM64** | \`${stem}-windows-arm64-setup.exe\` / \`-portable.zip\` | Bundled in \`-portable.zip\` |
| **Linux · x86_64** | \`${stem}-linux-x64.AppImage\` / \`.deb\` / \`.rpm\` | \`${cliStem}-linux-x64.tar.gz\` |
| **Linux · ARM64** | \`${stem}-linux-arm64.AppImage\` / \`.deb\` / \`.rpm\` | \`${cliStem}-linux-arm64.tar.gz\` |

> SHA-256 checksums for every binary and installer are recorded in \`${CHECKSUMS_FILE}\`.
${changelog}`;
}

function gh(args, input) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    input,
    maxBuffer: 16 * 1024 * 1024,
  });
}

async function main() {
  const args = process.argv.slice(2);
  const value = (flag) => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : undefined;
  };

  const tag = value('--tag');
  const version = value('--version') || (tag ? tag.replace(/^v/, '') : '');
  const sha = value('--sha');
  const dirArg = value('--dir');
  const keepDraft = args.includes('--draft');

  if (!tag || !version || !sha || !dirArg) {
    throw new Error(
      'Usage: publish.mjs --tag <vX.Y.Z> --version <X.Y.Z> --sha <40-hex-sha> --dir <assetsDir> [--draft] [--dry-run]',
    );
  }
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error('--sha must be an immutable 40-char Git commit SHA');
  }

  const directory = resolve(dirArg);
  const repository = process.env.GH_REPO || 'james-6-23/ModelProbe';
  const body = buildReleaseNotes(version, tag);
  const files = await assembleRelease({
    version,
    tag,
    repository,
    directory,
    notes: body,
  });

  if (args.includes('--dry-run')) {
    console.log(files.join('\n'));
    return;
  }

  if (!process.env.GH_REPO) {
    throw new Error('GH_REPO environment variable is required');
  }

  // Verify immutable tag -> commit SHA did not drift while builds were running
  const commit = JSON.parse(
    gh([
      'api',
      `repos/${repository}/commits/${encodeURIComponent(`refs/tags/${tag}`)}`,
    ]),
  );
  if (commit.sha !== sha) {
    throw new Error(
      `Tag ${tag} moved since the build started (${sha} -> ${commit.sha})`,
    );
  }

  const pages = JSON.parse(
    gh([
      'api',
      `repos/${repository}/releases?per_page=100`,
      '--paginate',
      '--slurp',
    ]),
  );
  const matches = pages.flat().filter((r) => r.tag_name === tag);
  if (matches.length > 1) {
    throw new Error(
      `${tag} has multiple releases; remove duplicate drafts before retrying`,
    );
  }
  let release = matches[0];
  if (release && !release.draft) {
    throw new Error(
      `${tag} is already published; refusing to overwrite published release assets`,
    );
  }

  const isPrerelease = version.includes('-');

  // Step 1: Create or update as draft first while uploading all assets atomically
  if (!release) {
    release = JSON.parse(
      gh(
        ['api', '--method', 'POST', `repos/${repository}/releases`, '--input', '-'],
        JSON.stringify({
          tag_name: tag,
          name: `ModelProbe ${tag}`,
          draft: true,
          prerelease: isPrerelease,
          body,
        }),
      ),
    );
  }

  gh([
    'release',
    'upload',
    tag,
    ...files.map((name) => join(directory, name)),
    '--repo',
    repository,
    '--clobber',
  ]);

  // Step 2: Atomically flip draft -> published once 100% of assets are uploaded
  if (!keepDraft) {
    release = JSON.parse(
      gh(
        [
          'api',
          '--method',
          'PATCH',
          `repos/${repository}/releases/${release.id}`,
          '--input',
          '-',
        ],
        JSON.stringify({
          draft: false,
          prerelease: isPrerelease,
          body,
        }),
      ),
    );
  }

  const stateLabel = keepDraft ? 'Draft release' : 'Published release';
  console.log(`${stateLabel} ready: ${release.html_url}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### ${stateLabel}\n\n- **Release**: ${release.html_url}\n- **Commit**: \`${sha}\`\n- **Assets**: ${files.length} verified files uploaded\n`,
    );
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
