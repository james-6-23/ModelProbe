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
const CONVENTIONAL_RE =
  /^(?<type>[a-zA-Z]+)(?:\((?<scope>[^)]+)\))?(?<breaking>!)?:\s*(?<subject>.+)$/;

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
  if (winX64Entry) platforms['windows-x64'] = undefined;
  if (winX64Entry) platforms['windows-x86_64'] = winX64Entry;
  if (winArm64Entry) platforms['windows-aarch64'] = winArm64Entry;
  if (linuxX64Entry) platforms['linux-x86_64'] = linuxX64Entry;
  if (linuxArm64Entry) platforms['linux-aarch64'] = linuxArm64Entry;
  delete platforms['windows-x64'];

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

/**
 * Formats commits into concise, single-line bullet items (filtering out
 * version-bump / CI noise unless no user-facing commits exist).
 */
export function formatSimpleCommitList(commits) {
  if (!commits || commits.length === 0) return [];

  const userFacing = [];
  const fallback = [];

  for (const commit of commits) {
    const raw = (commit.subject || '').trim();
    if (!raw) continue;

    const match = CONVENTIONAL_RE.exec(raw);
    const type = match?.groups?.type?.toLowerCase() ?? '';
    const scope = match?.groups?.scope?.toLowerCase() ?? '';
    const cleanText = (match?.groups?.subject ?? raw).trim();

    const isInternalNoise =
      ['ci', 'build', 'test', 'chore'].includes(type) ||
      scope === 'release' ||
      /^bump version\b/i.test(cleanText);

    const line = `- ${cleanText}`;
    fallback.push(line);
    if (!isInternalNoise) {
      userFacing.push(line);
    }
  }

  return userFacing.length > 0 ? userFacing : fallback;
}

function readGitHistoryForTag(tag) {
  try {
    const sortedTags = execFileSync(
      'git',
      ['tag', '-l', 'v*', '--sort=-version:refname'],
      { encoding: 'utf8' },
    )
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    const tagIdx = sortedTags.indexOf(tag);
    const prevTag =
      tagIdx >= 0 ? sortedTags[tagIdx + 1] || null : sortedTags[0] || null;
    const range = prevTag ? `${prevTag}..${tag}` : tag;

    const raw = execFileSync(
      'git',
      ['log', '--no-merges', '--format=%H%x1f%h%x1f%s%x1e', range, '-n', '30'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );

    const commits = raw
      .split('\x1e')
      .map((record) => record.trim())
      .filter(Boolean)
      .map((record) => {
        const [fullSha = '', shortSha = '', subject = ''] =
          record.split('\x1f');
        return {
          fullSha: fullSha.trim(),
          shortSha: shortSha.trim(),
          subject: subject.trim(),
        };
      });

    return { prevTag, commits };
  } catch {
    return { prevTag: null, commits: [] };
  }
}

export function buildInAppUpdateNotes(
  version,
  tag,
  _repository = 'james-6-23/ModelProbe',
  historyOverride = null,
) {
  const { commits } = historyOverride ?? readGitHistoryForTag(tag);
  const items = formatSimpleCommitList(commits);
  if (items.length > 0) return items.join('\n');
  return `- ModelProbe v${version} 常规优化与问题修复`;
}

export function buildReleaseNotes(
  version,
  tag,
  repository = 'james-6-23/ModelProbe',
  historyOverride = null,
) {
  const stem = `ModelProbe-${version}`;
  const cliStem = `modelprobe-cli-${version}`;
  const dl = (file) =>
    `https://github.com/${repository}/releases/download/${tag}/${file}`;

  const { prevTag, commits } = historyOverride ?? readGitHistoryForTag(tag);
  const items = formatSimpleCommitList(commits);

  const changelogBlock =
    items.length > 0
      ? `### 更新内容\n\n${items.join('\n')}${
          prevTag
            ? `\n\n完整变更对比：[${prevTag}...${tag}](https://github.com/${repository}/compare/${prevTag}...${tag})`
            : ''
        }\n\n`
      : '';

  return `${changelogBlock}### 下载安装

| 系统 | 下载链接 | 说明 |
| :--- | :--- | :--- |
| **macOS** | [安装包 (.dmg)](${dl(`${stem}-macos-universal.dmg`)}) | Apple Silicon (M 系列) 与 Intel 通用 |
| **Windows (64位)** | [安装版 (.exe)](${dl(`${stem}-windows-x64-setup.exe`)}) · [免安装版 (.zip)](${dl(`${stem}-windows-x64-portable.zip`)}) · [MSI](${dl(`${stem}-windows-x64.msi`)}) | Windows 10 / 11 常规 64 位电脑 |
| **Windows (ARM64)** | [安装版 (.exe)](${dl(`${stem}-windows-arm64-setup.exe`)}) · [免安装版 (.zip)](${dl(`${stem}-windows-arm64-portable.zip`)}) | ARM 架构 Windows 设备 |
| **Linux (x64)** | [deb](${dl(`${stem}-linux-x64.deb`)}) · [AppImage](${dl(`${stem}-linux-x64.AppImage`)}) · [rpm](${dl(`${stem}-linux-x64.rpm`)}) | 常规 64 位 Linux |
| **Linux (ARM64)** | [deb](${dl(`${stem}-linux-arm64.deb`)}) · [AppImage](${dl(`${stem}-linux-arm64.AppImage`)}) · [rpm](${dl(`${stem}-linux-arm64.rpm`)}) | ARM64 Linux |
| **命令行 CLI** | [macOS](${dl(`${cliStem}-macos-universal.tar.gz`)}) · [Linux x64](${dl(`${cliStem}-linux-x64.tar.gz`)}) · [Linux ARM64](${dl(`${cliStem}-linux-arm64.tar.gz`)}) | Windows 版 CLI 已内置于免安装 \`.zip\` 中 |

- **旧版升级**：已安装用户可在应用内「设置 → 关于与更新」直接检查更新。
- **macOS 首次打开**：若提示无法打开，拖入「应用程序」后在终端运行：\`sudo xattr -rd com.apple.quarantine /Applications/ModelProbe.app\`
- **文件校验**：所有安装包哈希值见 [SHA256SUMS](${dl(CHECKSUMS_FILE)})。
`;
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

  if (args.includes('--render-notes')) {
    if (!tag || !version) {
      throw new Error('Usage: publish.mjs --tag <vX.Y.Z> --render-notes');
    }
    const repo = process.env.GH_REPO || 'james-6-23/ModelProbe';
    process.stdout.write(buildReleaseNotes(version, tag, repo));
    return;
  }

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
  const body = buildReleaseNotes(version, tag, repository);
  const inAppNotes = buildInAppUpdateNotes(version, tag, repository);
  const files = await assembleRelease({
    version,
    tag,
    repository,
    directory,
    notes: inAppNotes,
  });

  if (args.includes('--dry-run')) {
    console.log(files.join('\n'));
    return;
  }

  if (!process.env.GH_REPO) {
    throw new Error('GH_REPO environment variable is required');
  }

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
