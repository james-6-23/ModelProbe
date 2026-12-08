import { describe, expect, it } from 'vitest';
import {
  buildInAppUpdateNotes,
  buildReleaseNotes,
  formatSimpleCommitList,
} from '../../scripts/release/publish.mjs';

const SAMPLE_HISTORY = {
  prevTag: 'v0.1.0',
  commits: [
    {
      fullSha: 'f239b4083facfaa0b8d25ded99bfd0ac4fb4c164',
      shortSha: 'f239b40',
      subject:
        'chore(release): bump version to 0.1.1 and sync frontend build version',
    },
    {
      fullSha: 'ae69bb242b22ea8e2726b292d7354011e21d2f3f',
      shortSha: 'ae69bb2',
      subject: 'perf: 优化 Windows 渲染与批量测活流畅度',
    },
    {
      fullSha: '7c01e47d2d4286b5d0b74d674b94cc4fa661fe9e',
      shortSha: '7c01e47',
      subject: 'feat(lab,settings): 新增网络代理配置与自定义测试提示词',
    },
  ],
};

describe('release notes generator (publish.mjs)', () => {
  it('filters out release/chore noise and strips conventional commit prefixes cleanly', () => {
    const list = formatSimpleCommitList(SAMPLE_HISTORY.commits);
    expect(list).toEqual([
      '- 优化 Windows 渲染与批量测活流畅度',
      '- 新增网络代理配置与自定义测试提示词',
    ]);
  });

  it('builds clean, minimal Release notes with clickable download links', () => {
    const md = buildReleaseNotes(
      '0.1.1',
      'v0.1.1',
      'james-6-23/ModelProbe',
      SAMPLE_HISTORY,
    );

    expect(md).toContain('### 更新内容');
    expect(md).toContain('### 下载安装');
    expect(md).toContain(
      '[安装包 (.dmg)](https://github.com/james-6-23/ModelProbe/releases/download/v0.1.1/ModelProbe-0.1.1-macos-universal.dmg)',
    );
    expect(md).toContain(
      '[安装版 (.exe)](https://github.com/james-6-23/ModelProbe/releases/download/v0.1.1/ModelProbe-0.1.1-windows-x64-setup.exe)',
    );
    expect(md).toContain(
      '[deb](https://github.com/james-6-23/ModelProbe/releases/download/v0.1.1/ModelProbe-0.1.1-linux-x64.deb)',
    );
    expect(md).not.toContain('[!TIP]');
    expect(md).not.toContain('<details>');
  });

  it('builds clean bullet-only in-app updater notes', () => {
    const inApp = buildInAppUpdateNotes(
      '0.1.1',
      'v0.1.1',
      'james-6-23/ModelProbe',
      SAMPLE_HISTORY,
    );
    expect(inApp).toBe(
      '- 优化 Windows 渲染与批量测活流畅度\n- 新增网络代理配置与自定义测试提示词',
    );
  });
});
