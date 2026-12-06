import { describe, expect, it } from 'vitest';
import { formatArgs } from './store.js';
import { downloadName } from '../routes/archive.js';

describe('archive', () => {
  it('selects formats per quality', () => {
    expect(formatArgs('audio')).toEqual(['-f', 'ba[ext=m4a]/ba/b']);
    const v = formatArgs('720');
    expect(v).toContain('bv*+ba/b');
    expect(v[v.indexOf('-S') + 1]).toBe('res:720,vcodec:h264,acodec:aac');
    expect(v).toContain('--merge-output-format');
  });

  it('builds safe download file names', () => {
    expect(downloadName('Teil 1/2: "Test" <neu>?', 'abcdefghijk', '1080', 'mp4')).toBe('Teil 1-2- -Test- -neu- (1080p).mp4');
    expect(downloadName(null, 'abcdefghijk', 'audio', 'm4a')).toBe('abcdefghijk.m4a');
    expect(downloadName('Ärger   mit\tTabs', 'x', 'audio', 'm4a')).toBe('Ärger mit-Tabs.m4a');
  });
});
