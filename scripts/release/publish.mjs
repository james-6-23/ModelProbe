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

/**
 * Parses raw commit entries `{ fullSha, shortSha, subject, body }[]` into
 * structured Conventional Commit groups for readable release notes.
 */
export function categorizeCommits(commits, repository = 'james-6-23/ModelProbe') {
  const groups = {
    features: [],
    improvements: [],
    fixes: [],
    maintenance: [],
  };

  for (const commit of commits) {
    const rawSubject = (commit.subject || '').trim();
    if (!rawSubject) continue;

    const match = CONVENTIONAL_RE.exec(rawSubject);
    const type = match?.groups?.type?.toLowerCase() ?? 'other';
    const scope = match?.groups?.scope?.trim() ?? '';
    const subject = match?.groups?.subject?.trim() ?? rawSubject;
    const isReleaseBump =
      type === 'chore' &&
      (scope === 'release' || /^bump version\b/i.test(subject));

    // Extract bullet items (`- ...` or `* ...`) from commit body for rich detail
    const bodyBullets = [];
    const lines = (commit.body || '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((l) => l.trim());
    let currentBullet = '';
    for (const line of lines) {
      if (/^(?:signed-off-by|co-authored-by):/i.test(line)) continue;
      const bulletMatch = /^[-*]\s+(.+)$/.exec(line);
      if (bulletMatch) {
        if (currentBullet) bodyBullets.push(currentBullet);
        currentBullet = bulletMatch[1].trim();
      } else if (currentBullet && line !== '') {
        currentBullet = `${currentBullet} ${line}`;
      } else if (line === '' && currentBullet) {
        bodyBullets.push(currentBullet);
        currentBullet = '';
      }
    }
    if (currentBullet) bodyBullets.push(currentBullet);

    const commitLink = commit.fullSha
      ? `[\`${commit.shortSha}\`](https://github.com/${repository}/commit/${commit.fullSha})`
      : `\`${commit.shortSha}\``;
    const scopePrefix = scope ? `**\`${scope}\`** — ` : '';
    const formatted = [
      `- ${scopePrefix}${subject} (${commitLink})`,
      ...bodyBullets.map((b) => `  - ${b}`),
    ].join('\n');

    if (isReleaseBump || ['ci', 'build', 'chore', 'test', 'docs'].includes(type)) {
      groups.maintenance.push(formatted);
    } else if (type === 'feat') {
      groups.features.push(formatted);
    } else if (type === 'fix') {
      groups.fixes.push(formatted);
    } else {
      groups.improvements.push(formatted);
    }
  }

  return groups;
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
      [
        'log',
        '--no-merges',
        '--format=%H%x1f%h%x1f%s%x1f%b%x1e',
        range,
        '-n',
        '40',
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );

    const commits = raw
      .split('\x1e')
      .map((record) => record.trim())
      .filter(Boolean)
      .map((record) => {
        const [fullSha = '', shortSha = '', subject = '', body = ''] =
          record.split('\x1f');
        return {
          fullSha: fullSha.trim(),
          shortSha: shortSha.trim(),
          subject: subject.trim(),
          body: body.trim(),
        };
      });

    return { prevTag, commits };
  } catch {
    return { prevTag: null, commits: [] };
  }
}

export function formatCategorizedChangelog({
  commits,
  prevTag = null,
  tag,
  repository = 'james-6-23/ModelProbe',
  allowHtmlDetails = true,
}) {
  if (!commits || commits.length === 0) return '';

  const groups = categorizeCommits(commits, repository);
  const sections = [];

  if (groups.features.length > 0) {
    sections.push(`### ✨ 新功能 · Features\n\n${groups.features.join('\n')}`);
  }
  if (groups.improvements.length > 0) {
    sections.push(
      `### ⚡ 性能与体验 · Performance & UX\n\n${groups.improvements.join('\n')}`,
    );
  }
  if (groups.fixes.length > 0) {
    sections.push(`### 🐛 问题修复 · Bug Fixes\n\n${groups.fixes.join('\n')}`);
  }

  if (groups.maintenance.length > 0) {
    if (
      allowHtmlDetails &&
      (groups.features.length > 0 ||
        groups.improvements.length > 0 ||
        groups.fixes.length > 0)
    ) {
      sections.push(
        `<details>\n<summary>🔧 构建与维护 · Build & Maintenance (${groups.maintenance.length})</summary>\n\n${groups.maintenance.join('\n')}\n\n</details>`,
      );
    } else {
      sections.push(
        `### 🔧 构建与维护 · Build & Maintenance\n\n${groups.maintenance.join('\n')}`,
      );
    }
  }

  if (prevTag && tag) {
    sections.push(
      `**完整变更对比 · Full Changelog**: [\`${prevTag}...${tag}\`](https://github.com/${repository}/compare/${prevTag}...${tag})`,
    );
  }

  return sections.join('\n\n');
}

/**
 * Pure-Markdown release notes embedded into `latest.json` for the in-app
 * Software Update preview (`SettingsScreen` -> `<MarkdownContent />`).
 */
export function buildInAppUpdateNotes(
  version,
  tag,
  repository = 'james-6-23/ModelProbe',
  historyOverride = null,
) {
  const { prevTag, commits } = historyOverride ?? readGitHistoryForTag(tag);
  const changelog = formatCategorizedChangelog({
    commits,
    prevTag,
    tag,
    repository,
    allowHtmlDetails: false,
  });
  if (changelog) return changelog;
  return `ModelProbe \`v${version}\` 已发布，包含稳定性与体验优化。`;
}

/**
 * Interactive GitHub Release body with 1-click direct asset links, OS package
 * recommendations, categorized changelog, and collapsible troubleshooting/CLI drawers.
 */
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
  const changelog = formatCategorizedChangelog({
    commits,
    prevTag,
    tag,
    repository,
    allowHtmlDetails: true,
  });

  const changelogSection = changelog
    ? `\n## 🚀 更新内容 · What's Changed${prevTag ? ` (since \`${prevTag}\`)` : ''}\n\n${changelog}\n\n---\n`
    : '';

  return `> **ModelProbe \`${tag}\`** — AI 接口协议探测、真假模型验真与密钥批量测活桌面工作台。
> 已安装旧版本的用户无需手动下载，可直接在应用内 **「设置 → 关于与更新 → 检查更新」** 一键热更新升级。

## 📥 一键下载安装 · Quick Downloads

> [!TIP]
> **快速选包指南**：
> - **🍎 macOS**：直接下载 **[macOS 通用安装包 (.dmg)](${dl(`${stem}-macos-universal.dmg`)})**（单包同时原生支持 Apple Silicon M1–M4 与 Intel 芯片）。
> - **🪟 Windows**：常规 64 位电脑选 **[Windows x64 安装版 (Setup.exe)](${dl(`${stem}-windows-x64-setup.exe`)})**，免安装即开即用选 **[绿色便携版 (.zip)](${dl(`${stem}-windows-x64-portable.zip`)})**。
> - **🐧 Linux**：Ubuntu / Debian 选 **[.deb](${dl(`${stem}-linux-x64.deb`)})**，Fedora / RHEL 选 **[.rpm](${dl(`${stem}-linux-x64.rpm`)})**，跨发行版免安装选 **[.AppImage](${dl(`${stem}-linux-x64.AppImage`)})**。

| 平台与架构 | 推荐桌面安装包（点击直接下载） | 备选格式 / 免安装版 | Headless CLI 命令行 |
| :--- | :--- | :--- | :--- |
| **🍎 macOS · Universal**<br><sub>Apple Silicon (M1–M4) + Intel 通用</sub> | **[📦 下载 \`.dmg\` 安装包（推荐）](${dl(`${stem}-macos-universal.dmg`)})** | [\`.app.tar.gz\` 应用归档](${dl(`${stem}-macos-universal.app.tar.gz`)}) | [\`modelprobe-cli\` (.tar.gz)](${dl(`${cliStem}-macos-universal.tar.gz`)}) |
| **🪟 Windows · x64**<br><sub>Windows 10 / 11 64 位标准版</sub> | **[📦 下载 \`Setup.exe\` 安装包（推荐）](${dl(`${stem}-windows-x64-setup.exe`)})** | [\`.msi\` 安装包](${dl(`${stem}-windows-x64.msi`)}) · [\`Portable.zip\` 免安装版](${dl(`${stem}-windows-x64-portable.zip`)}) | 内置于 [\`Portable.zip\`](${dl(`${stem}-windows-x64-portable.zip`)}) |
| **🪟 Windows · ARM64**<br><sub>Surface / Snapdragon X 原生版</sub> | **[📦 下载 \`ARM64 Setup.exe\`](${dl(`${stem}-windows-arm64-setup.exe`)})** | [\`Portable.zip\` 免安装版](${dl(`${stem}-windows-arm64-portable.zip`)}) | 内置于 [\`Portable.zip\`](${dl(`${stem}-windows-arm64-portable.zip`)}) |
| **🐧 Linux · x86_64**<br><sub>Ubuntu / Debian / Fedora / Arch (amd64)</sub> | **[📦 下载 \`.deb\` (Ubuntu/Debian)](${dl(`${stem}-linux-x64.deb`)})** · **[\`.AppImage\`](${dl(`${stem}-linux-x64.AppImage`)})** | [\`.rpm\` (Fedora/RHEL)](${dl(`${stem}-linux-x64.rpm`)}) | [\`modelprobe-cli\` (.tar.gz)](${dl(`${cliStem}-linux-x64.tar.gz`)}) |
| **🐧 Linux · ARM64**<br><sub>ARM64 Linux 桌面与服务器 (aarch64)</sub> | **[📦 下载 \`.deb\` (ARM64)](${dl(`${stem}-linux-arm64.deb`)})** · **[\`.AppImage\`](${dl(`${stem}-linux-arm64.AppImage`)})** | [\`.rpm\` (ARM64)](${dl(`${stem}-linux-arm64.rpm`)}) | [\`modelprobe-cli\` (.tar.gz)](${dl(`${cliStem}-linux-arm64.tar.gz`)}) |

---
${changelogSection}
## 🛠️ 常见问题与校验指南（点击展开）

<details>
<summary><b>🍎 macOS 首次打开提示「已损坏」或「无法验证开发者」怎么办？</b></summary>

当前开源社区构建包采用 Ad-hoc 本地签名（暂未绑定商业 Apple Developer ID 公证）。将 \`ModelProbe.app\` 拖入 \`/Applications\`（应用程序）目录后，在终端执行以下一行命令即可移除隔离属性正常打开：

\`\`\`bash
sudo xattr -rd com.apple.quarantine /Applications/ModelProbe.app
\`\`\`

</details>

<details>
<summary><b>⌨️ Headless CLI 命令行快速安装与使用</b></summary>

无需启动 GUI 桌面端，即可在终端、服务器或 CI 流水线中秒测任意 AI 接口与真假模型：

\`\`\`bash
# macOS (Apple Silicon + Intel 通用) 一键下载解压
curl -fsSL ${dl(`${cliStem}-macos-universal.tar.gz`)} | tar -xz
./modelprobe --help

# Linux x86_64 一键下载解压
curl -fsSL ${dl(`${cliStem}-linux-x64.tar.gz`)} | tar -xz
./modelprobe --help
\`\`\`

</details>

<details>
<summary><b>🔐 SHA-256 完整性校验与签名热更新机制</b></summary>

- 本次发版的所有安装包、便携包与 CLI 归档的 SHA-256 摘要均记录在 [\`${CHECKSUMS_FILE}\`](${dl(CHECKSUMS_FILE)}) 中，下载后可在同目录执行校验：
  \`\`\`bash
  shasum -a 256 -c ${CHECKSUMS_FILE} --ignore-missing
  \`\`\`
- 应用内热更新源 [\`${UPDATER_MANIFEST_FILE}\`](${dl(UPDATER_MANIFEST_FILE)}) 与各平台 \`.sig\` 签名文件由 Tauri Minisign 私钥签发，桌面端在替换升级前会强制校验证书签名。

</details>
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
