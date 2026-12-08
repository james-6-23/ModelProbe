#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SUPPORTED_PLATFORMS = [
  'macos-universal',
  'windows-x64',
  'windows-arm64',
  'linux-x64',
  'linux-arm64',
];

export function expectedAssetsForPlatform(platform, version) {
  const stem = `ModelProbe-${version}`;
  const cliStem = `modelprobe-cli-${version}`;
  switch (platform) {
    case 'macos-universal':
      return [
        `${stem}-macos-universal.dmg`,
        `${stem}-macos-universal.app.tar.gz`,
        `${cliStem}-macos-universal.tar.gz`,
      ];
    case 'windows-x64':
      return [
        `${stem}-windows-x64-setup.exe`,
        `${stem}-windows-x64.msi`,
        `${stem}-windows-x64-portable.zip`,
      ];
    case 'windows-arm64':
      return [
        `${stem}-windows-arm64-setup.exe`,
        `${stem}-windows-arm64-portable.zip`,
      ];
    case 'linux-x64':
      return [
        `${stem}-linux-x64.AppImage`,
        `${stem}-linux-x64.deb`,
        `${stem}-linux-x64.rpm`,
        `${cliStem}-linux-x64.tar.gz`,
      ];
    case 'linux-arm64':
      return [
        `${stem}-linux-arm64.AppImage`,
        `${stem}-linux-arm64.deb`,
        `${stem}-linux-arm64.rpm`,
        `${cliStem}-linux-arm64.tar.gz`,
      ];
    default:
      throw new Error(`Unsupported platform: ${platform}`);
  }
}

export function updaterAssetForPlatform(platform, version) {
  const stem = `ModelProbe-${version}`;
  switch (platform) {
    case 'macos-universal':
      return `${stem}-macos-universal.app.tar.gz`;
    case 'windows-x64':
      return `${stem}-windows-x64-setup.exe`;
    case 'windows-arm64':
      return `${stem}-windows-arm64-setup.exe`;
    case 'linux-x64':
      return `${stem}-linux-x64.AppImage`;
    case 'linux-arm64':
      return `${stem}-linux-arm64.AppImage`;
    default:
      throw new Error(`Unsupported platform: ${platform}`);
  }
}

export function expectedAllReleaseAssets(version) {
  return SUPPORTED_PLATFORMS.flatMap((p) =>
    expectedAssetsForPlatform(p, version),
  );
}

export function optionalSignatureAssets(version) {
  return SUPPORTED_PLATFORMS.map(
    (p) => `${updaterAssetForPlatform(p, version)}.sig`,
  );
}

function findSingleFile(dir, suffix) {
  if (!existsSync(dir)) {
    throw new Error(`Bundle directory not found: ${dir}`);
  }
  const matches = readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith(suffix.toLowerCase()))
    .map((f) => join(dir, f))
    .filter((p) => statSync(p).isFile());
  if (matches.length !== 1) {
    throw new Error(
      `Expected exactly 1 *${suffix} in ${dir}, found ${matches.length}: ${matches.map((m) => basename(m)).join(', ')}`,
    );
  }
  return matches[0];
}

function createTarGz(sourceDir, entryName, destArchive) {
  execFileSync('tar', ['-czf', destArchive, '-C', sourceDir, entryName], {
    stdio: 'inherit',
  });
}

function assertNonEmpty(filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`Missing staged release asset: ${filePath}`);
  }
  const st = statSync(filePath);
  if (!st.isFile() || st.size === 0) {
    throw new Error(`Empty or invalid staged release asset: ${filePath}`);
  }
}

function main() {
  const args = process.argv.slice(2);
  const value = (flag) => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : undefined;
  };

  const platform = value('--platform');
  const version = value('--version');
  const bundleDir = value('--bundle');
  const outDir = value('--out');
  const cliBin = value('--cli');
  const portableZip = value('--portable');

  if (!platform || !version || !bundleDir || !outDir) {
    throw new Error(
      'Usage: collect-assets.mjs --platform <platform> --version <version> --bundle <dir> --out <dir> [--cli <bin>] [--portable <zip>]',
    );
  }

  const resolvedBundle = resolve(bundleDir);
  const resolvedOut = resolve(outDir);
  mkdirSync(resolvedOut, { recursive: true });

  const stem = `ModelProbe-${version}`;
  const cliStem = `modelprobe-cli-${version}`;

  if (platform === 'macos-universal') {
    const dmg = findSingleFile(join(resolvedBundle, 'dmg'), '.dmg');
    copyFileSync(dmg, join(resolvedOut, `${stem}-macos-universal.dmg`));

    const macosDir = join(resolvedBundle, 'macos');
    const signedTarGz = join(macosDir, 'ModelProbe.app.tar.gz');
    const signedTarGzSig = `${signedTarGz}.sig`;
    const destTarGz = join(resolvedOut, `${stem}-macos-universal.app.tar.gz`);

    if (existsSync(signedTarGz)) {
      // Preserve exact byte-for-byte archive signed by Tauri's updater bundler
      copyFileSync(signedTarGz, destTarGz);
      if (existsSync(signedTarGzSig)) {
        copyFileSync(signedTarGzSig, `${destTarGz}.sig`);
      }
    } else {
      const appDir = join(macosDir, 'ModelProbe.app');
      if (!existsSync(appDir)) {
        throw new Error(`Missing ModelProbe.app at ${appDir}`);
      }
      createTarGz(macosDir, 'ModelProbe.app', destTarGz);
    }

    if (!cliBin || !existsSync(resolve(cliBin))) {
      throw new Error(`Missing macOS universal CLI binary: ${cliBin}`);
    }
    const resolvedCli = resolve(cliBin);
    createTarGz(
      resolve(resolvedCli, '..'),
      basename(resolvedCli),
      join(resolvedOut, `${cliStem}-macos-universal.tar.gz`),
    );
  } else if (platform === 'windows-x64' || platform === 'windows-arm64') {
    const nsis = findSingleFile(join(resolvedBundle, 'nsis'), '.exe');
    const destNsis = join(resolvedOut, `${stem}-${platform}-setup.exe`);
    copyFileSync(nsis, destNsis);
    if (existsSync(`${nsis}.sig`)) {
      copyFileSync(`${nsis}.sig`, `${destNsis}.sig`);
    }

    if (platform === 'windows-x64') {
      const msi = findSingleFile(join(resolvedBundle, 'msi'), '.msi');
      copyFileSync(msi, join(resolvedOut, `${stem}-windows-x64.msi`));
    }

    if (!portableZip || !existsSync(resolve(portableZip))) {
      throw new Error(`Missing Windows portable archive: ${portableZip}`);
    }
    copyFileSync(
      resolve(portableZip),
      join(resolvedOut, `${stem}-${platform}-portable.zip`),
    );
  } else if (platform === 'linux-x64' || platform === 'linux-arm64') {
    const appImage = findSingleFile(
      join(resolvedBundle, 'appimage'),
      '.AppImage',
    );
    const destAppImage = join(resolvedOut, `${stem}-${platform}.AppImage`);
    copyFileSync(appImage, destAppImage);
    if (existsSync(`${appImage}.sig`)) {
      copyFileSync(`${appImage}.sig`, `${destAppImage}.sig`);
    }

    const deb = findSingleFile(join(resolvedBundle, 'deb'), '.deb');
    copyFileSync(deb, join(resolvedOut, `${stem}-${platform}.deb`));

    const rpm = findSingleFile(join(resolvedBundle, 'rpm'), '.rpm');
    copyFileSync(rpm, join(resolvedOut, `${stem}-${platform}.rpm`));

    if (!cliBin || !existsSync(resolve(cliBin))) {
      throw new Error(`Missing Linux CLI binary: ${cliBin}`);
    }
    const resolvedCli = resolve(cliBin);
    createTarGz(
      resolve(resolvedCli, '..'),
      basename(resolvedCli),
      join(resolvedOut, `${cliStem}-${platform}.tar.gz`),
    );
  } else {
    throw new Error(`Unsupported platform: ${platform}`);
  }

  for (const expected of expectedAssetsForPlatform(platform, version)) {
    assertNonEmpty(join(resolvedOut, expected));
  }
  console.log(
    `Staged ${platform} assets:\n  - ${expectedAssetsForPlatform(platform, version).join('\n  - ')}`,
  );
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
