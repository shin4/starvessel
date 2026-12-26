import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { isDisallowedUriScheme, MarkdownBlocks, parseMarkdownBlocks } from '../components/MarkdownBlocks';
import { createFixtureClient } from '../core/fixture-client';

describe('streaming Markdown boundaries', () => {
  it('keeps an incomplete marker literal until content arrives', () => {
    for (const prefix of ['# ', '####\t', '- ', '  *  ', '+ \t', '1. ', '  12.\t']) {
      expect(parseMarkdownBlocks(prefix)).toEqual([{ kind: 'paragraph', text: prefix }]);
      expect(parseMarkdownBlocks('前文\r\n' + prefix)).toEqual([{ kind: 'paragraph', text: '前文\n' + prefix }]);
      const block = prefix.startsWith('#')
        ? { kind: 'heading', level: prefix.trim().length, text: '正文' }
        : { kind: 'list', ordered: /\d/.test(prefix), items: ['正文'] };
      expect(parseMarkdownBlocks('前文\r\n' + prefix + '正文')).toEqual([
        { kind: 'paragraph', text: '前文' }, block,
      ]);
    }
  });

  it('consumes every prefix and restores list, heading and code boundaries', () => {
    const mixed = '- 一\n- 二\n1. 三\n2. 四\n### 结束\n```md\n+ \n```';
    for (let i = 1; i <= mixed.length; i++) {
      expect(parseMarkdownBlocks(mixed.slice(0, i))).not.toContainEqual({ kind: 'paragraph', text: '' });
    }
    expect(parseMarkdownBlocks(mixed)).toEqual([
      { kind: 'list', ordered: false, items: ['一', '二'] },
      { kind: 'list', ordered: true, items: ['三', '四'] },
      { kind: 'heading', level: 3, text: '结束' },
      { kind: 'code', lang: 'md', code: '+ ' },
    ]);
  });
});

describe('MarkdownBlocks WebView security baseline (#7)', () => {
  it('escapes raw HTML tags with zero script execution or raw DOM injection', () => {
    const client = createFixtureClient();
    const { container } = render(
      <MarkdownBlocks
        text={'安全检查：<script>window.__pwn=1</script><img src="x" onerror="alert(1)" />'}
        client={client}
      />,
    );

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<script>window.__pwn=1</script>');
  });

  it('opens remote images only in the external browser after a click', () => {
    const client = createFixtureClient();
    const { container } = render(
      <MarkdownBlocks
        text={'架构图：![远端图](https://cdn.example.invalid/tracker.png)'}
        client={client}
      />,
    );

    // Must NOT auto-render an <img> tag before explicit user click
    expect(container.querySelector('img')).toBeNull();
    const placeholder = screen.getByTestId('remote-image-placeholder');
    expect(placeholder).toHaveTextContent('cdn.example.invalid');

    const open = vi.spyOn(client.host, 'openExternal').mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole('button', { name: '在浏览器中打开' }));
    expect(open).toHaveBeenCalledWith('https://cdn.example.invalid/tracker.png');
    expect(container.querySelector('img')).toBeNull();
  });

  it('never reads image bytes and only requests a scoped reveal on click', async () => {
    const client = createFixtureClient();
    const reveal = vi.spyOn(client.host, 'revealPath').mockRejectedValue(new Error('outside'));
    const notify = vi.fn();
    const { container } = render(
      <MarkdownBlocks
        text={'![合法](docs/jwt-flow.svg)\n\n![越界](../../.ssh/id_rsa)\n\n![越界](..\\private.png)'}
        client={client}
        onNotify={notify}
      />,
    );
    expect(container.querySelector('img, [src], [data-asset-url]')).toBeNull();
    expect(screen.getAllByText(/已拦截链接/)).toHaveLength(2);
    expect(reveal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '合法 · docs/jwt-flow.svg' }));
    expect(reveal).toHaveBeenCalledWith('docs/jwt-flow.svg', true);
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith('无法定位文件：docs/jwt-flow.svg'));
  });

  it('blocks non-http URI schemes (javascript:, smb://, ms-msdt:, vscode://, blob:, ftp:, UNC) while allowing http/https and local/Windows paths', () => {
    expect(isDisallowedUriScheme('smb://evil.local/share')).toBe(true);
    expect(isDisallowedUriScheme('ms-msdt:/id/PCWDiagnostic')).toBe(true);
    expect(isDisallowedUriScheme('vscode://file/etc/passwd')).toBe(true);
    expect(isDisallowedUriScheme('ftp://files.example.com/a')).toBe(true);
    expect(isDisallowedUriScheme('blob:https://example.com/123')).toBe(true);
    expect(isDisallowedUriScheme('javascript:alert(1)')).toBe(true);
    expect(isDisallowedUriScheme('//unc-server/share/doc.txt')).toBe(true);
    expect(isDisallowedUriScheme('\\\\unc-server\\share\\doc.txt')).toBe(true);

    // Allowed: http/https, relative paths, and Windows drive paths
    expect(isDisallowedUriScheme('https://example.com/spec')).toBe(false);
    expect(isDisallowedUriScheme('http://127.0.0.1:3425')).toBe(false);
    expect(isDisallowedUriScheme('src/auth.rs')).toBe(false);
    expect(isDisallowedUriScheme('C:\\Users\\dev\\src\\auth.rs')).toBe(false);

    const client = createFixtureClient();
    const openSpy = vi.spyOn(client.host, 'openExternal').mockResolvedValue();
    const revealSpy = vi.spyOn(client.host, 'revealPath').mockResolvedValue();

    render(
      <MarkdownBlocks
        text={
          '[危险JS](javascript:alert(1)) [危险SMB](smb://evil/share) [危险MSDT](ms-msdt:/id/x) ![坏图](blob:https://evil/x) [文档](https://example.com/spec) [源码](src/auth.rs)'
        }
        client={client}
      />,
    );

    expect(screen.getAllByText(/已拦截链接/)).toHaveLength(3);
    expect(screen.getByText(/已拦截不安全图片协议/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '文档' }));
    expect(openSpy).toHaveBeenCalledWith('https://example.com/spec');

    fireEvent.click(screen.getByRole('button', { name: '源码' }));
    expect(revealSpy).toHaveBeenCalledWith('src/auth.rs');
  });

  it('memoizes settled blocks by value so streaming appends do not re-render earlier blocks or remount on settle', () => {
    const client = createFixtureClient();
    const renderCounts = new Map<number, number>();
    const onBlockRender = (index: number) => {
      renderCounts.set(index, (renderCounts.get(index) ?? 0) + 1);
    };

    const { rerender } = render(
      <MarkdownBlocks
        text={'第一段已落定。\n\n第二段正在流式'}
        streaming={true}
        client={client}
        onBlockRender={onBlockRender}
      />,
    );

    expect(renderCounts.get(0)).toBe(1);
    expect(renderCounts.get(1)).toBe(1);

    // Stream additional chunks into block 1
    rerender(
      <MarkdownBlocks
        text={'第一段已落定。\n\n第二段正在流式输出更多字符'}
        streaming={true}
        client={client}
        onBlockRender={onBlockRender}
      />,
    );

    // Block 0 MUST NOT re-render when only block 1 changes
    expect(renderCounts.get(0)).toBe(1);
    expect(renderCounts.get(1)).toBe(2);

    // Transition streaming true -> false must NOT re-render or remount settled blocks
    rerender(
      <MarkdownBlocks
        text={'第一段已落定。\n\n第二段正在流式输出更多字符'}
        streaming={false}
        client={client}
        onBlockRender={onBlockRender}
      />,
    );

    expect(renderCounts.get(0)).toBe(1);
    expect(renderCounts.get(1)).toBe(2);
  });
});
