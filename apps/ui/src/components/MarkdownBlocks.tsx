import { memo, useMemo, useState, type ReactNode } from 'react';
import { ExternalLink, FileImage, ShieldAlert } from 'lucide-react';
import type { CoreClient } from '../core/client';
import { useT, type Messages } from '../i18n';

/**
 * Safe incremental block-level Markdown renderer.
 *
 * Security & Performance Guarantees:
 * - ZERO raw HTML rendering, ZERO `dangerouslySetInnerHTML`, ZERO `innerHTML`.
 * - Remote http/https images NEVER auto-fetch; they render an explicit click-to-load
 *   placeholder card ("点击加载远程图片") to prevent silent tracking-pixel leaks.
 * - Local images resolve strictly through `client.host.assetUrl(path)` (`sv-asset://`).
 * - External links strictly allow `http:`/`https:` via `client.host.openExternal`.
 * - Settled blocks are memoized (`React.memo`) so 200 tok/s streaming only re-renders
 *   the active trailing block.
 */

type BlockNode =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'paragraph'; text: string };

export function parseMarkdownBlocks(source: string): BlockNode[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Fenced code block
    if (line.trimStart().startsWith('```')) {
      const lang = line.trimStart().slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing ```
      blocks.push({ kind: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // Headings (# to ####)
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line);
    if (headingMatch) {
      const level = Math.min(4, headingMatch[1].length) as 1 | 2 | 3 | 4;
      blocks.push({ kind: 'heading', level, text: headingMatch[2].trim() });
      i += 1;
      continue;
    }

    // Table (header | separator | rows)
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(lines[i + 1])
    ) {
      const splitRow = (raw: string) =>
        raw
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim());
      const headers = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      blocks.push({ kind: 'table', headers, rows });
      continue;
    }

    // Blockquote
    if (line.trimStart().startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trimStart().startsWith('>')) {
        quoteLines.push(lines[i].trimStart().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'quote', lines: quoteLines });
      continue;
    }

    // Unordered or ordered list
    const ulMatch = /^\s*[-*+]\s+(.+)$/.exec(line);
    const olMatch = /^\s*\d+\.\s+(.+)$/.exec(line);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const items: string[] = [];
      const matcher = ordered ? /^\s*\d+\.\s+(.+)$/ : /^\s*[-*+]\s+(.+)$/;
      while (i < lines.length) {
        const m = matcher.exec(lines[i]);
        if (!m) break;
        items.push(m[1]);
        i += 1;
      }
      blocks.push({ kind: 'list', ordered, items });
      continue;
    }

    // Paragraph: collect until blank line or structural opener
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trimStart().startsWith('```') &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !lines[i].trimStart().startsWith('>') &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

function isRemoteHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Allowlist-based URI scheme guard:
 * Rejects any explicit URI scheme other than http:/https: (excluding Windows drive paths like C:\foo)
 * as well as protocol-relative / UNC paths (//host/share).
 */
export function isDisallowedUriScheme(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.startsWith('//') || trimmed.startsWith('\\\\')) {
    return true;
  }
  // Allow Windows drive letters (e.g. C:\path or C:/path) as local paths
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    return false;
  }
  // Any other explicit URI scheme (smb:, ftp:, ms-msdt:, vscode:, blob:, javascript:, data:, file:, etc.)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return !isRemoteHttpUrl(trimmed);
  }
  return false;
}

function RemoteImagePlaceholder({ alt, url }: { alt: string; url: string }) {
  const t = useT().markdown;
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  const host = useMemo(() => {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  }, [url]);

  if (loaded && !failed) {
    return (
      <span className="my-2 block sv-block p-2">
        <img
          src={url}
          alt={alt || t.remoteImage}
          className="block max-w-full rounded-[2px]"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
        <span className="mt-1.5 block text-xs" style={{ color: 'var(--sv-ink-subtle)' }}>
          {t.remoteImageCaption(host, alt)}
        </span>
      </span>
    );
  }

  return (
    <span
      className="my-2 flex flex-wrap items-center justify-between gap-3 px-3 py-2 sv-block"
      data-testid="remote-image-placeholder"
      data-remote-src={url}
    >
      <span className="flex items-center gap-2 min-w-0">
        <ShieldAlert
          size={15}
          aria-hidden="true"
          style={{ color: 'var(--sv-ink-muted)', flexShrink: 0 }}
        />
        <span className="text-xs min-w-0 truncate" style={{ color: 'var(--sv-ink-muted)' }}>
          {failed
            ? t.remoteBlockedByCsp(host)
            : t.remoteAutoLoadBlocked(host, alt)}
        </span>
      </span>
      <button
        type="button"
        className="sv-btn text-xs"
        onClick={() => {
          setFailed(false);
          setLoaded(true);
        }}
      >
        {failed ? t.retryRemote : t.loadRemote}
      </button>
    </span>
  );
}

function LocalAssetImage({
  alt,
  localPath,
  client,
  onNotify,
}: {
  alt: string;
  localPath: string;
  client: CoreClient;
  onNotify?: (msg: string) => void;
}) {
  const t = useT().markdown;
  const [imgError, setImgError] = useState(false);
  const resolvedUrl = client.host.assetUrl(localPath);
  const isBlocked = resolvedUrl.startsWith('sv-asset://blocked-out-of-scope/');

  return (
    <span
      className="my-2 flex flex-col gap-1.5 px-3 py-2 sv-block"
      data-testid="local-asset-card"
      data-asset-url={resolvedUrl}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 min-w-0">
          <FileImage size={14} aria-hidden="true" style={{ color: 'var(--sv-ink-muted)', flexShrink: 0 }} />
          <span className="sv-mono text-xs truncate" style={{ color: 'var(--sv-ink)' }}>
            {localPath}
          </span>
          <span
            className="sv-mono text-[11px] px-1.5 py-0.5 rounded-[2px]"
            style={{
              backgroundColor: 'var(--sv-surface)',
              color: isBlocked ? 'var(--sv-ink)' : 'var(--sv-ink-subtle)',
              fontWeight: isBlocked ? 600 : 400,
            }}
          >
            {isBlocked ? t.outOfScope : 'sv-asset://'}
          </span>
        </span>
        {!isBlocked && (
          <button
            type="button"
            className="sv-btn sv-btn-ghost text-xs"
            onClick={() => {
              void client.host.revealPath(localPath);
              onNotify?.(t.revealedInFileManager(localPath));
            }}
          >
            {t.revealFile}
          </button>
        )}
      </span>
      {!isBlocked && !imgError && (
        <img
          src={resolvedUrl}
          alt={alt || localPath}
          className="block max-h-48 max-w-full object-contain rounded-[2px]"
          onError={() => setImgError(true)}
        />
      )}
      {(isBlocked || imgError) && (
        <span className="text-xs" style={{ color: isBlocked ? 'var(--sv-ink)' : 'var(--sv-ink-subtle)' }}>
          {isBlocked
            ? t.outOfScopeNote
            : t.assetChannelNote(resolvedUrl)}
        </span>
      )}
    </span>
  );
}

/**
 * Parse inline markdown safely into React nodes (code, bold, italic, images, links).
 * All raw HTML tags remain plain text strings automatically escaped by React.
 */
function renderInline(
  text: string,
  client: CoreClient,
  t: Messages['markdown'],
  onNotify?: (msg: string) => void,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRegex =
    /(!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const key = `inl_${keyIdx++}`;
    if (match[1] && match[3] !== undefined) {
      // Image: ![alt](src)
      const alt = match[2] ?? '';
      const src = match[3];
      if (isRemoteHttpUrl(src)) {
        nodes.push(<RemoteImagePlaceholder key={key} alt={alt} url={src} />);
      } else if (isDisallowedUriScheme(src)) {
        nodes.push(
          <span key={key} className="sv-mono text-xs" style={{ color: 'var(--sv-ink-muted)', textDecoration: 'line-through' }}>
            {t.unsafeImageScheme(src)}
          </span>,
        );
      } else {
        nodes.push(
          <LocalAssetImage key={key} alt={alt} localPath={src} client={client} onNotify={onNotify} />,
        );
      }
    } else if (match[4] !== undefined && match[5] !== undefined) {
      // Link: [label](href)
      const label = match[4];
      const href = match[5];
      if (isRemoteHttpUrl(href)) {
        nodes.push(
          <button
            key={key}
            type="button"
            className="inline-flex items-center gap-1 underline underline-offset-2 cursor-pointer bg-transparent border-0 p-0"
            style={{ color: 'var(--sv-ink)' }}
            onClick={() => {
              void client.host.openExternal(href).catch((err: unknown) => {
                onNotify?.(err instanceof Error ? err.message : t.openExternalFailed);
              });
            }}
          >
            <span>{label}</span>
            <ExternalLink size={12} aria-hidden="true" />
          </button>,
        );
      } else if (isDisallowedUriScheme(href)) {
        nodes.push(
          <span key={key} className="sv-mono text-xs" style={{ color: 'var(--sv-ink-muted)', textDecoration: 'line-through' }}>
            {t.blockedLink(label)}
          </span>,
        );
      } else {
        // Local file path -> revealPath
        nodes.push(
          <button
            key={key}
            type="button"
            className="sv-mono underline underline-offset-2 cursor-pointer bg-transparent border-0 p-0 text-[0.9em]"
            style={{ color: 'var(--sv-ink)' }}
            onClick={() => {
              void client.host.revealPath(href);
              onNotify?.(t.revealedLocalFile(href));
            }}
          >
            {label}
          </button>,
        );
      }
    } else if (match[6] !== undefined) {
      // Inline code
      nodes.push(
        <code
          key={key}
          className="text-[0.9em]"
          style={{ color: 'var(--sv-ink)' }}
        >
          {match[6]}
        </code>,
      );
    } else if (match[7] !== undefined) {
      // Bold (strictly font-weight: 600)
      nodes.push(
        <strong key={key} style={{ fontWeight: 600 }}>
          {match[7]}
        </strong>,
      );
    }

    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function blocksEqual(a: BlockNode, b: BlockNode): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'heading':
      return b.kind === 'heading' && a.level === b.level && a.text === b.text;
    case 'code':
      return b.kind === 'code' && a.lang === b.lang && a.code === b.code;
    case 'paragraph':
      return b.kind === 'paragraph' && a.text === b.text;
    case 'quote':
      return (
        b.kind === 'quote' &&
        a.lines.length === b.lines.length &&
        a.lines.every((ln, idx) => ln === b.lines[idx])
      );
    case 'list':
      return (
        b.kind === 'list' &&
        a.ordered === b.ordered &&
        a.items.length === b.items.length &&
        a.items.every((it, idx) => it === b.items[idx])
      );
    case 'table':
      return (
        b.kind === 'table' &&
        a.headers.length === b.headers.length &&
        a.rows.length === b.rows.length &&
        a.headers.every((h, idx) => h === b.headers[idx]) &&
        a.rows.every(
          (row, rIdx) =>
            row.length === b.rows[rIdx].length &&
            row.every((cell, cIdx) => cell === b.rows[rIdx][cIdx]),
        )
      );
  }
}

interface MarkdownBlockViewProps {
  block: BlockNode;
  deferred: boolean;
  client: CoreClient;
  onNotify?: (msg: string) => void;
  onBlockRender?: (index: number) => void;
  blockIndex: number;
}

const MarkdownBlockView = memo(
  function MarkdownBlockView({
    block,
    deferred,
    client,
    onNotify,
    onBlockRender,
    blockIndex,
  }: MarkdownBlockViewProps) {
    onBlockRender?.(blockIndex);
    // Subscribes the memoized block to language switches (blocked-link text is localized)
    const t = useT().markdown;
    const wrapperClass = deferred ? 'sv-deferred-block' : undefined;

  switch (block.kind) {
    case 'heading': {
      const sizeClass =
        block.level === 1
          ? 'text-lg mt-4 mb-2'
          : block.level === 2
            ? 'text-base mt-3.5 mb-1.5'
            : 'text-[0.9375rem] mt-3 mb-1';
      return (
        <div
          role="heading"
          aria-level={Math.min(6, block.level + 2)}
          className={`${sizeClass} ${wrapperClass ?? ''}`}
          style={{ fontWeight: 600, color: 'var(--sv-ink)' }}
        >
          {renderInline(block.text, client, t, onNotify)}
        </div>
      );
    }

    case 'code':
      return (
        <div className={`my-2.5 sv-block overflow-hidden ${wrapperClass ?? ''}`}>
          {block.lang && (
            <div
              className="px-3 py-1 text-[11px] sv-mono border-b flex items-center justify-between"
              style={{ borderColor: 'var(--sv-border)', color: 'var(--sv-ink-subtle)' }}
            >
              <span>{block.lang}</span>
            </div>
          )}
          <pre
            className="m-0 px-3 py-2.5 overflow-x-auto text-[0.8125rem] leading-[1.5]"
            style={{ backgroundColor: 'var(--sv-surface)', color: 'var(--sv-ink)' }}
          >
            <code>{block.code}</code>
          </pre>
        </div>
      );

    case 'quote':
      return (
        <blockquote
          className={`my-2 pl-3 py-0.5 text-[0.875rem] ${wrapperClass ?? ''}`}
          style={{
            borderInlineStart: '2px solid var(--sv-border-strong)',
            color: 'var(--sv-ink-muted)',
          }}
        >
          {block.lines.map((ln, idx) => (
            <p key={idx} className="my-0.5">
              {renderInline(ln, client, t, onNotify)}
            </p>
          ))}
        </blockquote>
      );

    case 'list': {
      const ListTag = block.ordered ? 'ol' : 'ul';
      return (
        <ListTag
          className={`my-2 pl-5 space-y-1 text-[0.9375rem] ${block.ordered ? 'list-decimal' : 'list-disc'} ${wrapperClass ?? ''}`}
        >
          {block.items.map((item, idx) => (
            <li key={idx}>{renderInline(item, client, t, onNotify)}</li>
          ))}
        </ListTag>
      );
    }

    case 'table':
      return (
        <div className={`my-2.5 sv-block overflow-x-auto ${wrapperClass ?? ''}`}>
          <table className="w-full border-collapse text-[0.8125rem]">
            <thead>
              <tr>
                {block.headers.map((h, idx) => (
                  <th
                    key={idx}
                    className="px-3 py-1.5 text-left border-b"
                    style={{
                      borderColor: 'var(--sv-border)',
                      color: 'var(--sv-ink-muted)',
                      fontWeight: 600,
                    }}
                  >
                    {renderInline(h, client, t, onNotify)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rIdx) => (
                <tr key={rIdx} className="border-b last:border-b-0" style={{ borderColor: 'var(--sv-border)' }}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="px-3 py-1.5 align-top">
                      {renderInline(cell, client, t, onNotify)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );

    case 'paragraph':
      return (
        <p className={`my-1.5 text-[0.9375rem] leading-[1.6] ${wrapperClass ?? ''}`}>
          {renderInline(block.text, client, t, onNotify)}
        </p>
      );
  }
  },
  (prev, next) =>
    prev.blockIndex === next.blockIndex &&
    prev.deferred === next.deferred &&
    prev.client === next.client &&
    prev.onNotify === next.onNotify &&
    prev.onBlockRender === next.onBlockRender &&
    blocksEqual(prev.block, next.block),
);

export interface MarkdownBlocksProps {
  text: string;
  streaming?: boolean;
  client: CoreClient;
  onNotify?: (msg: string) => void;
  /** Optional test instrumentation callback fired when a block actually renders. */
  onBlockRender?: (index: number) => void;
}

export function MarkdownBlocks({
  text,
  streaming = false,
  client,
  onNotify,
  onBlockRender,
}: MarkdownBlocksProps) {
  const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);

  return (
    <div className="sv-prose max-w-[74ch]">
      {blocks.map((block, index) => {
        const isLast = index === blocks.length - 1;
        // Apply content-visibility: auto only to settled, below-initial-fold blocks
        const deferred = (!isLast || !streaming) && index >= 5;
        return (
          <MarkdownBlockView
            key={`${index}-${block.kind}`}
            blockIndex={index}
            block={block}
            deferred={deferred}
            client={client}
            onNotify={onNotify}
            onBlockRender={onBlockRender}
          />
        );
      })}
    </div>
  );
}
