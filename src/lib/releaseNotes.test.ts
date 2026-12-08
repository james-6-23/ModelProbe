import { describe, expect, it } from 'vitest';
import {
  buildInAppUpdateNotes,
  buildReleaseNotes,
  categorizeCommits,
} from '../../scripts/release/publish.mjs';

const SAMPLE_HISTORY = {
  prevTag: 'v0.1.0',
  commits: [
    {
      fullSha: 'f239b4083facfaa0b8d25ded99bfd0ac4fb4c164',
      shortSha: 'f239b40',
      subject:
        'chore(release): bump version to 0.1.1 and sync frontend build version',
      body: '',
    },
    {
      fullSha: 'ae69bb242b22ea8e2726b292d7354011e21d2f3f',
      shortSha: 'ae69bb2',
      subject: 'perf: reduce Windows rendering cost and probe-time churn',
      body: '- Batch tester:probe-progress events every 100ms\n- Cache clipboard peek by content hash',
    },
    {
      fullSha: '7c01e47d2d4286b5d0b74d674b94cc4fa661fe9e',
      shortSha: '7c01e47',
      subject:
        'feat(lab,settings): outbound proxy settings and custom test prompt',
      body: '- Support HTTP/HTTPS/SOCKS5/SOCKS5h proxies with live connectivity check',
    },
  ],
};

describe('release notes generator (publish.mjs)', () => {
  it('categorizes conventional commits and extracts commit body sub-bullets', () => {
    const groups = categorizeCommits(
      SAMPLE_HISTORY.commits,
      'james-6-23/ModelProbe',
    );
    expect(groups.features).toHaveLength(1);
    expect(groups.features[0]).toContain('**`lab,settings`**');
    expect(groups.features[0]).toContain(
      'Support HTTP/HTTPS/SOCKS5/SOCKS5h proxies',
    );
    expect(groups.improvements).toHaveLength(1);
    expect(groups.improvements[0]).toContain('Batch tester:probe-progress');
    expect(groups.maintenance).toHaveLength(1);
  });

  it('builds interactive GitHub Release notes with direct download links and collapsible guides', () => {
    const md = buildReleaseNotes(
      '0.1.1',
      'v0.1.1',
      'james-6-23/ModelProbe',
      SAMPLE_HISTORY,
    );

    // Direct 1-click download URLs for every major platform
    expect(md).toContain(
      'https://github.com/james-6-23/ModelProbe/releases/download/v0.1.1/ModelProbe-0.1.1-macos-universal.dmg',
    );
    expect(md).toContain(
      'https://github.com/james-6-23/ModelProbe/releases/download/v0.1.1/ModelProbe-0.1.1-windows-x64-setup.exe',
    );
    expect(md).toContain(
      'https://github.com/james-6-23/ModelProbe/releases/download/v0.1.1/ModelProbe-0.1.1-linux-x64.deb',
    );
    // Categorized changelog + Full Changelog compare link + collapsible drawers
    expect(md).toContain('### ✨ 新功能 · Features');
    expect(md).toContain('### ⚡ 性能与体验 · Performance & UX');
    expect(md).toContain(
      'https://github.com/james-6-23/ModelProbe/compare/v0.1.0...v0.1.1',
    );
    expect(md).toContain('sudo xattr -rd com.apple.quarantine');
    expect(md).toContain('<details>');
  });

  it('builds pure-Markdown in-app updater notes without raw HTML tags', () => {
    const inApp = buildInAppUpdateNotes(
      '0.1.1',
      'v0.1.1',
      'james-6-23/ModelProbe',
      SAMPLE_HISTORY,
    );
    expect(inApp).toContain('### ✨ 新功能 · Features');
    expect(inApp).not.toContain('<details>');
    expect(inApp).not.toContain('<summary>');
  });
});
