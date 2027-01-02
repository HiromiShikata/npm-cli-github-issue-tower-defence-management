import type { ReactNode } from 'react';
import { listMarkdownCheckboxLines } from '../../domain/markdownCheckbox';
import { ProjectItemAttachmentMedia } from './ProjectItemAttachmentMedia';
import { ProjectItemCopyCodeButton } from './ProjectItemCopyCodeButton';
import { replaceEmojiShortcodes } from './ProjectItemEmoji';
import { ProjectItemInlineCodeCopy } from './ProjectItemInlineCodeCopy';
import {
  noProjectItemMarkdownReferences,
  type ProjectItemMarkdownReferences,
  parseIssueReferenceUrl,
  referenceTitleKey,
  splitIssueReferences,
} from './ProjectItemIssueReference';
import { sanitizeProjectItemHtml } from './ProjectItemMarkdownSanitizer';
import {
  BARE_GITHUB_ATTACHMENT_URL_PATTERN,
  imageSourceOf,
  localAttachmentUrlOf,
} from './ProjectItemMediaSource';
import { ProjectItemMermaidDiagram } from './ProjectItemMermaidDiagram';
import { ProjectItemReferenceLink } from './ProjectItemReferenceLink';
import { ProjectItemSanitizedHtml } from './ProjectItemSanitizedHtml';
import './ProjectItemMarkdown.css';

export const safeExternalHref = (target: string): string | null => {
  const normalized = Array.from(target)
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint > 0x20 && codePoint !== 0x7f;
    })
    .join('')
    .toLowerCase();
  return /^(https:|mailto:)/.test(normalized) ? target : null;
};

const INLINE_HTML_OR_URL_PATTERN =
  /(<([a-zA-Z][\w-]*)\b[^>]*>[^<]*<\/\2>|https:\/\/[^\s<>]*[^\s<>.,;:!?"')\]])/g;

const referenceLinkNode = (
  label: string,
  nameWithOwner: string,
  number: number,
  href: string,
  key: string,
  references: ProjectItemMarkdownReferences,
): ReactNode => (
  <ProjectItemReferenceLink
    fallbackText={label}
    href={href}
    key={key}
    number={number}
    title={
      references.titles.get(referenceTitleKey(nameWithOwner, number)) ?? null
    }
  />
);

const textNodes = (
  text: string,
  keyPrefix: string,
  references: ProjectItemMarkdownReferences,
): ReactNode[] =>
  splitIssueReferences(text, references.repositoryNameWithOwner).map(
    (segment, index) =>
      segment.kind === 'text'
        ? replaceEmojiShortcodes(segment.text)
        : referenceLinkNode(
            segment.label,
            segment.nameWithOwner,
            segment.number,
            `https://github.com/${segment.nameWithOwner}/issues/${segment.number}`,
            `${keyPrefix}-reference-${index}`,
            references,
          ),
  );

const lineNodes = (
  line: string,
  keyPrefix: string,
  references: ProjectItemMarkdownReferences,
): ReactNode[] => {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  for (const match of line.matchAll(INLINE_HTML_OR_URL_PATTERN)) {
    const start = match.index ?? 0;
    const token = match[0];
    if (start > lastIndex) {
      nodes.push(
        ...textNodes(
          line.slice(lastIndex, start),
          `${keyPrefix}-${lastIndex}`,
          references,
        ),
      );
    }
    const key = `${keyPrefix}-${start}`;
    if (token.startsWith('<')) {
      nodes.push(
        <ProjectItemSanitizedHtml
          className="console-markdown-inline-html"
          html={sanitizeProjectItemHtml(token, references.itemUrl)}
          key={key}
          tagName="span"
        />,
      );
    } else {
      const issueUrl = parseIssueReferenceUrl(token);
      const href = safeExternalHref(token);
      if (issueUrl !== null && href !== null) {
        nodes.push(
          referenceLinkNode(
            token,
            issueUrl.nameWithOwner,
            issueUrl.number,
            href,
            key,
            references,
          ),
        );
      } else {
        nodes.push(
          href ? (
            <a href={href} key={key} rel="noreferrer" target="_blank">
              {token}
            </a>
          ) : (
            token
          ),
        );
      }
    }
    lastIndex = start + token.length;
  }
  if (lastIndex < line.length) {
    nodes.push(
      ...textNodes(
        line.slice(lastIndex),
        `${keyPrefix}-${lastIndex}`,
        references,
      ),
    );
  }
  return nodes;
};

const plainText = (
  text: string,
  keyPrefix: string,
  references: ProjectItemMarkdownReferences,
): ReactNode[] => {
  const nodes: ReactNode[] = [];
  let offset = 0;
  for (const line of text.split('\n')) {
    if (offset > 0) nodes.push(<br key={`${keyPrefix}-br-${offset}`} />);
    nodes.push(...lineNodes(line, `${keyPrefix}-${offset}`, references));
    offset += line.length + 1;
  }
  return nodes;
};

const inlineMarkdown = (
  text: string,
  references: ProjectItemMarkdownReferences,
): ReactNode[] => {
  const next = (character: string): number[] => {
    const positions = Array<number>(text.length + 1).fill(-1);
    for (let index = text.length - 1; index >= 0; index -= 1) {
      positions[index] =
        text[index] === character ? index : positions[index + 1];
    }
    return positions;
  };
  const nextCloseBracket = next(']');
  const nextCloseParenthesis = next(')');
  const nextAsterisk = next('*');
  const nextUnderscore = next('_');
  const nextBacktick = next('`');
  const nextTilde = next('~');
  const tokens = /(!?\[|\*\*|__|~~|`|\*|_)/g;
  const parts: string[] = [];
  let plainTextEnd = 0;
  let match = tokens.exec(text);
  while (match) {
    const start = match.index;
    const token = match[0];
    let end = -1;
    if (token === '[' || token === '![') {
      const closeBracket = nextCloseBracket[start + token.length];
      if (
        closeBracket > start + token.length &&
        text[closeBracket + 1] === '('
      ) {
        const closeParenthesis = nextCloseParenthesis[closeBracket + 2];
        if (closeParenthesis >= closeBracket + 2) end = closeParenthesis + 1;
      }
    } else {
      const nextDelimiter =
        token === '`'
          ? nextBacktick[start + 1]
          : token === '~~'
            ? nextTilde[start + token.length]
            : token.includes('*')
              ? nextAsterisk[start + token.length]
              : nextUnderscore[start + token.length];
      if (nextDelimiter > start + token.length) {
        if (
          (token === '**' || token === '__' || token === '~~') &&
          text[nextDelimiter + 1] === token[0]
        ) {
          end = nextDelimiter + 2;
        } else if (token === '`' || token === '*' || token === '_') {
          end = nextDelimiter + 1;
        }
      }
    }
    if (end === -1) {
      tokens.lastIndex = start + 1;
      match = tokens.exec(text);
      continue;
    }
    if (start > plainTextEnd) parts.push(text.slice(plainTextEnd, start));
    parts.push(text.slice(start, end));
    plainTextEnd = end;
    tokens.lastIndex = end;
    match = tokens.exec(text);
  }
  if (plainTextEnd < text.length) parts.push(text.slice(plainTextEnd));
  return parts.map((part, partIndex) => {
    const link = part.match(/^(!?)\[([^\]]+)\]\(([^)]*)\)$/);
    if (link) {
      const target = link[3].trim();
      const href = safeExternalHref(target) ?? localAttachmentUrlOf(target);
      const imageSrc = imageSourceOf(target, references.itemUrl);
      if (link[1] && imageSrc !== null) {
        return (
          <img
            alt={link[2]}
            key={`image-${link[2]}-${target}`}
            src={imageSrc}
          />
        );
      }
      return link[1] ? (
        href ? (
          <a
            href={href}
            key={`image-link-${link[2]}-${target}`}
            rel="noreferrer"
            target="_blank"
          >
            {link[2]}
          </a>
        ) : (
          link[2]
        )
      ) : href ? (
        <a
          href={href}
          key={`link-${link[2]}-${target}`}
          rel="noreferrer"
          target="_blank"
        >
          {link[2]}
        </a>
      ) : (
        link[2]
      );
    }
    if (
      (part.startsWith('**') && part.endsWith('**')) ||
      (part.startsWith('__') && part.endsWith('__'))
    ) {
      return <strong key={`strong-${part}`}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('~~') && part.endsWith('~~')) {
      return <del key={`del-${part}`}>{part.slice(2, -2)}</del>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <ProjectItemInlineCodeCopy
          code={part.slice(1, -1)}
          key={`code-${part}`}
        />
      );
    }
    if (
      (part.startsWith('*') && part.endsWith('*')) ||
      (part.startsWith('_') && part.endsWith('_'))
    ) {
      return <em key={`em-${part}`}>{part.slice(1, -1)}</em>;
    }
    return plainText(part, `plain-${partIndex}`, references);
  });
};

const tableCellAlignment = (
  separator: string,
): 'center' | 'left' | 'right' | undefined => {
  const leftColon = separator.startsWith(':');
  const rightColon = separator.endsWith(':');
  if (leftColon && rightColon) return 'center';
  if (rightColon) return 'right';
  if (leftColon) return 'left';
  return undefined;
};

const LIST_ITEM_PATTERN = /^(\s*)([-*+]|\d+\.)\s+(.*)$/;
const ORDERED_MARKER_PATTERN = /^\d+\.$/;
const TASK_ITEM_PATTERN = /^\[([ xX])\]\s+(.*)$/;
const HTML_BLOCK_START_PATTERN = /^\s*<\/?[a-zA-Z][\w-]*(\s|\/?>|$)/;
const HTML_PARAGRAPH_STOP_PATTERN = /^\s*<\/?[a-zA-Z]/;

const diffCodeChildren = (code: string[]): ReactNode[] => {
  let offset = 0;
  return code.flatMap((line, lineIndex) => {
    const text = lineIndex === code.length - 1 ? line : `${line}\n`;
    if (text === '') return [];
    const key = `diff-line-${offset}`;
    offset += text.length;
    const className = line.startsWith('+')
      ? 'console-markdown-diff-line-added'
      : line.startsWith('-')
        ? 'console-markdown-diff-line-removed'
        : null;
    return [
      className === null ? (
        text
      ) : (
        <span className={className} key={key}>
          {text}
        </span>
      ),
    ];
  });
};

const readIndentedDiffFence = (
  lines: string[],
  start: number,
): { block: ReactNode; next: number } | null => {
  const opening = lines[start].match(/^(\s+)```diff\s*$/);
  if (opening === null) return null;
  const indent = opening[1].length;
  const code: string[] = [];
  let index = start + 1;
  while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
    code.push(lines[index].replace(new RegExp(`^ {0,${indent}}`), ''));
    index += 1;
  }
  return {
    block: (
      <pre className="console-markdown-diff-block" key={`diff-${start}`}>
        <code className="language-diff">{diffCodeChildren(code)}</code>
      </pre>
    ),
    next: index + 1,
  };
};

const listItemNode = (
  content: string,
  key: string,
  children: ReactNode[],
  references: ProjectItemMarkdownReferences,
  checkboxIndex: number | undefined,
  onToggleTask: ((checkboxIndex: number) => void) | undefined,
): ReactNode => {
  const task = TASK_ITEM_PATTERN.exec(content);
  if (task === null) {
    return (
      <li key={key}>
        {inlineMarkdown(content, references)}
        {children}
      </li>
    );
  }
  return (
    <li className="console-markdown-task-item" key={key}>
      <input
        defaultChecked={task[1] !== ' '}
        disabled={onToggleTask === undefined}
        onChange={
          checkboxIndex === undefined || onToggleTask === undefined
            ? undefined
            : () => onToggleTask(checkboxIndex)
        }
        type="checkbox"
      />
      {inlineMarkdown(task[2], references)}
      {children}
    </li>
  );
};

const parseListAt = (
  lines: string[],
  start: number,
  references: ProjectItemMarkdownReferences,
  checkboxIndexByLine: Map<number, number>,
  onToggleTask: ((checkboxIndex: number) => void) | undefined,
): { node: ReactNode; next: number } => {
  const first = LIST_ITEM_PATTERN.exec(lines[start]);
  if (first === null) {
    return { node: null, next: start + 1 };
  }
  const baseIndent = first[1].length;
  const ordered = ORDERED_MARKER_PATTERN.test(first[2]);
  const items: ReactNode[] = [];
  let hasTaskItem = false;
  let index = start;
  while (index < lines.length) {
    const match = LIST_ITEM_PATTERN.exec(lines[index]);
    if (
      match === null ||
      match[1].length !== baseIndent ||
      ORDERED_MARKER_PATTERN.test(match[2]) !== ordered
    ) {
      break;
    }
    hasTaskItem = hasTaskItem || TASK_ITEM_PATTERN.test(match[3]);
    const itemLineIndex = index;
    const children: ReactNode[] = [];
    index += 1;
    while (index < lines.length) {
      const nested = LIST_ITEM_PATTERN.exec(lines[index]);
      if (nested !== null && nested[1].length > baseIndent) {
        const parsed = parseListAt(
          lines,
          index,
          references,
          checkboxIndexByLine,
          onToggleTask,
        );
        children.push(parsed.node);
        index = parsed.next;
        continue;
      }
      const indentedDiffFence = readIndentedDiffFence(lines, index);
      if (indentedDiffFence === null) {
        break;
      }
      children.push(indentedDiffFence.block);
      index = indentedDiffFence.next;
    }
    items.push(
      listItemNode(
        match[3],
        `item-${start}-${items.length}`,
        children,
        references,
        checkboxIndexByLine.get(itemLineIndex),
        onToggleTask,
      ),
    );
  }
  const List = ordered ? 'ol' : 'ul';
  return {
    node: (
      <List
        className={hasTaskItem ? 'console-markdown-task-list' : undefined}
        key={`list-${start}`}
      >
        {items}
      </List>
    ),
    next: index,
  };
};

const markdown = (
  body: string,
  references: ProjectItemMarkdownReferences,
  onToggleTask: ((checkboxIndex: number) => void) | undefined,
): ReactNode => {
  const lines = body.replace(/\r/g, '').split('\n');
  const checkboxIndexByLine = new Map<number, number>();
  listMarkdownCheckboxLines(body).forEach((checkbox, checkboxIndex) => {
    checkboxIndexByLine.set(checkbox.lineIndex, checkboxIndex);
  });
  const blocks: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }
    if (line.trim() === '```mermaid') {
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].startsWith('```')) {
        code.push(lines[index]);
        index += 1;
      }
      index += 1;
      blocks.push(
        <ProjectItemMermaidDiagram
          code={code.join('\n')}
          key={`mermaid-${index}`}
        />,
      );
      continue;
    }
    const indentedDiffFence = readIndentedDiffFence(lines, index);
    if (indentedDiffFence !== null) {
      blocks.push(indentedDiffFence.block);
      index = indentedDiffFence.next;
      continue;
    }
    const codeFence =
      onToggleTask === undefined
        ? line.startsWith('```')
          ? { language: line.slice(3).trim(), marker: '```', legacy: true }
          : null
        : (() => {
            const match = /^(`{3,}|~{3,})(.*)$/.exec(line);
            return match === null
              ? null
              : {
                  language: match[1].startsWith('`') ? match[2].trim() : '',
                  marker: match[1],
                  legacy: false,
                };
          })();
    if (codeFence !== null) {
      const { language, marker } = codeFence;
      const code: string[] = [];
      index += 1;
      while (
        index < lines.length &&
        (codeFence.legacy
          ? !lines[index].startsWith('```')
          : !lines[index].trim().startsWith(marker))
      ) {
        code.push(lines[index]);
        index += 1;
      }
      index += 1;
      const codeText = code.join('\n');
      blocks.push(
        <div className="console-markdown-code-block" key={`code-${index}`}>
          <ProjectItemCopyCodeButton code={codeText} />
          <pre
            className={
              language === 'diff' ? 'console-markdown-diff-block' : undefined
            }
          >
            <code className={language ? `language-${language}` : undefined}>
              {language === 'diff' ? diffCodeChildren(code) : codeText}
            </code>
          </pre>
        </div>,
      );
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const headingContent = inlineMarkdown(heading[2], references);
      const headingKey = `heading-${index}`;
      const headingElement =
        heading[1].length === 1 ? (
          <h1 key={headingKey}>{headingContent}</h1>
        ) : heading[1].length === 2 ? (
          <h2 key={headingKey}>{headingContent}</h2>
        ) : heading[1].length === 3 ? (
          <h3 key={headingKey}>{headingContent}</h3>
        ) : heading[1].length === 4 ? (
          <h4 key={headingKey}>{headingContent}</h4>
        ) : heading[1].length === 5 ? (
          <h5 key={headingKey}>{headingContent}</h5>
        ) : (
          <h6 key={headingKey}>{headingContent}</h6>
        );
      blocks.push(headingElement);
      index += 1;
      continue;
    }
    if (line.startsWith('> ')) {
      const quote: string[] = [];
      while (index < lines.length && lines[index].startsWith('> ')) {
        quote.push(lines[index].slice(2));
        index += 1;
      }
      blocks.push(
        <blockquote key={`quote-${index}`}>
          {markdown(quote.join('\n'), references, onToggleTask)}
        </blockquote>,
      );
      continue;
    }
    if (
      /^\|.*\|$/.test(line) &&
      index + 1 < lines.length &&
      /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?$/.test(lines[index + 1])
    ) {
      const rows: string[][] = [];
      while (index < lines.length && /^\|.*\|$/.test(lines[index])) {
        rows.push(
          lines[index]
            .replace(/^\||\|$/g, '')
            .split('|')
            .map((cell) => cell.trim()),
        );
        index += 1;
      }
      const [header, ...bodyRows] = rows;
      const alignments = bodyRows[0].map(tableCellAlignment);
      blocks.push(
        <table key={`table-${index}`}>
          <thead>
            <tr>
              {header.map((cell, cellIndex) => (
                <th
                  key={`header-${cell}`}
                  style={{ textAlign: alignments[cellIndex] }}
                >
                  {inlineMarkdown(cell, references)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {bodyRows.slice(1).map((row) => (
              <tr key={`row-${row.join('|')}`}>
                {row.map((cell, cellIndex) => (
                  <td
                    key={`cell-${cell}`}
                    style={{ textAlign: alignments[cellIndex] }}
                  >
                    {inlineMarkdown(cell, references)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }
    if (LIST_ITEM_PATTERN.test(line)) {
      const parsed = parseListAt(
        lines,
        index,
        references,
        checkboxIndexByLine,
        onToggleTask,
      );
      blocks.push(parsed.node);
      index = parsed.next;
      continue;
    }
    if (HTML_BLOCK_START_PATTERN.test(line)) {
      const html: string[] = [];
      while (index < lines.length && lines[index].trim()) {
        html.push(lines[index]);
        index += 1;
      }
      blocks.push(
        <ProjectItemSanitizedHtml
          className="console-markdown-html"
          html={sanitizeProjectItemHtml(html.join('\n'), references.itemUrl)}
          key={`html-${index}`}
        />,
      );
      continue;
    }
    const paragraph: string[] = [line];
    index += 1;
    while (
      index < lines.length &&
      lines[index].trim() &&
      !/^(#{1,6})\s|^```|^\s+```diff\s*$|^> |^\s*[-*+]\s+|^\s*\d+\.\s+/.test(
        lines[index],
      ) &&
      !HTML_PARAGRAPH_STOP_PATTERN.test(lines[index])
    ) {
      paragraph.push(lines[index]);
      index += 1;
    }
    const attachmentUrl = paragraph.length === 1 ? paragraph[0].trim() : '';
    if (
      references.itemUrl !== null &&
      BARE_GITHUB_ATTACHMENT_URL_PATTERN.test(attachmentUrl)
    ) {
      blocks.push(
        <p key={`attachment-${index}`}>
          <ProjectItemAttachmentMedia
            itemUrl={references.itemUrl}
            url={attachmentUrl}
          />
        </p>,
      );
      continue;
    }
    blocks.push(
      <p key={`paragraph-${index}`}>
        {inlineMarkdown(paragraph.join('\n'), references)}
      </p>,
    );
  }
  return blocks;
};

export type ProjectItemMarkdownProps = {
  body: string;
  variant?: 'body' | 'comment';
  references?: ProjectItemMarkdownReferences;
  onToggleTask?: (checkboxIndex: number) => void;
};

export const ProjectItemMarkdown = ({
  body,
  variant = 'body',
  references = noProjectItemMarkdownReferences,
  onToggleTask,
}: ProjectItemMarkdownProps) => (
  <div
    className={
      variant === 'comment'
        ? 'console-markdown console-markdown-comment'
        : 'console-markdown'
    }
  >
    {markdown(body, references, onToggleTask)}
  </div>
);
