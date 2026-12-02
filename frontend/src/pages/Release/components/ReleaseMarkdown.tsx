import { useId } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { buildMdTable, isReleaseTableHeader, isReleaseTableSeparator, parseCompleteMdTable, type MdTableRow } from '@/utils/markdownTable';
import './releaseMarkdown.css';

type MarkdownNode = {
  type: string;
  depth?: number;
  value?: string;
  identifier?: string;
  children?: MarkdownNode[];
  data?: { hName?: string; hProperties?: object };
  position?: { start: { offset?: number; line?: number }; end: { offset?: number; line?: number } };
};

function shiftOffsets(node: MarkdownNode, offset: number) {
  for (const point of [node.position?.start, node.position?.end]) {
    if (point?.offset !== undefined) point.offset += offset;
  }
  node.children?.forEach((child) => shiftOffsets(child, offset));
}

/** 引用定义在整篇文档中生效，包括其他章节的引用块和列表。 */
function documentDefinitions(tree: MarkdownNode): MarkdownNode[] {
  const definitions: MarkdownNode[] = [];
  const collect = (node: MarkdownNode) => {
    if (node.type === 'definition' || node.type === 'footnoteDefinition') {
      definitions.push(node);
    }
    node.children?.forEach(collect);
  };
  collect(tree);
  return definitions;
}

/** 片段解析只需知道引用标识，目标、标题和脚注正文由整篇文档的定义节点解析。 */
function createFragmentParser(parse: (source: string) => MarkdownNode, tree: MarkdownNode) {
  const definitions = documentDefinitions(tree).map(node => node.type === 'footnoteDefinition'
    ? `[^${node.identifier}]: x` : `[${node.identifier}]: /`);
  // 定义前置避免开放代码吞入定义；独立块边界同时终止脚注，保护片段首行缩进。
  const prefix = definitions.length ? definitions.join('\n\n') + '\n\n<!-- -->\n\n' : '';
  return (value: string) => {
    const parsed = parse(prefix + value);
    parsed.children = parsed.children?.filter((node) => (node.position?.start.offset || 0) >= prefix.length);
    shiftOffsets(parsed, -prefix.length);
    return parsed;
  };
}

/** 只转换 Markdown HTML 节点中的换行标签，不改写代码示例里的原文。 */
function transformBreakTags(tree: MarkdownNode, parse: (source: string) => MarkdownNode) {
  const visit = (node: MarkdownNode) => {
    if (node.children) node.children = node.children.flatMap((child) => {
      const tag = child.type === 'html' && child.value?.match(/^<br\s*\/?>/i);
      if (tag) {
        const lineBreak = { type: 'break' };
        if (child.value === tag[0]) {
          return node.type === 'paragraph' ? [lineBreak] : [{ type: 'paragraph', children: [lineBreak] }];
        }
        // 行首 br 会把后续 Markdown 吞入 HTML 块，交回原解析器恢复其语义。
        const remainder = parse(child.value!.slice(tag[0].length));
        shiftOffsets(remainder, (child.position?.start.offset || 0) + tag[0].length);
        visit(remainder);
        const blocks = remainder.children || [];
        if (blocks[0]?.type === 'paragraph') blocks[0].children?.unshift(lineBreak);
        else blocks.unshift({ type: 'paragraph', children: [lineBreak] });
        return blocks;
      }
      visit(child);
      return [child];
    });
  };
  visit(tree);
}

function remarkBreakTags(this: { parse: (source: string) => MarkdownNode }) {
  return (tree: MarkdownNode) => {
    transformBreakTags(tree, createFragmentParser((source) => this.parse(source), tree));
  };
}

/** 恢复字段文本的物理换行和缩进，不改写转义、代码或 HTML 节点。 */
function restoreFieldWhitespace(tree: MarkdownNode, source: string) {
  const visit = (node: MarkdownNode) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (node.type === 'text' && start !== undefined && end !== undefined) {
      const raw = source.slice(start, end);
      if (raw.replace(/\s/g, '') === node.value?.replace(/\s/g, '')) node.value = raw;
    }
    node.children?.forEach(visit);
  };
  visit(tree);
}

/** 返回生成器字段闭合行的下一行。缺列、多列或无法确定结束位置时保留原位置。 */
function generatedRowEnd(lines: string[], start: number): number {
  const first = lines[start];
  if (!first?.startsWith('|')) return start;
  const pipes = (first.match(/(?<!\\)\|/g) || []).length;
  const closed = (line: string) => /(?<!\\)\|[ \t]*$/.test(line);
  if (pipes === 3 && closed(first)) return start + 1;
  if (pipes !== 2) return start;
  for (let i = start + 1; i < lines.length; i++) {
    const count = (lines[i].match(/(?<!\\)\|/g) || []).length;
    if (count) return count === 1 && closed(lines[i]) ? i + 1 : start;
  }
  return start;
}

function parseFieldBlocks(value: string, parseFragment: (source: string) => MarkdownNode) {
  const parsed = parseFragment(value);
  transformBreakTags(parsed, parseFragment);
  restoreFieldWhitespace(parsed, value);
  const prepareFieldNodes = (node: MarkdownNode) => {
    // 字段文本保留已恢复的空白；局部位置不再对应整篇文档。
    if (node.type === 'text') node.type = 'releaseFieldText';
    delete node.position;
    node.children?.forEach(prepareFieldNodes);
  };
  prepareFieldNodes(parsed);
  return parsed.children || [];
}

/** 仅恢复生成器两列表格，整篇仍使用同一 Markdown 树和引用定义。 */
function remarkGeneratedTables(this: { parse: (source: string) => MarkdownNode }, options: { includeSingleLine: boolean }) {
  const parse = (source: string) => this.parse(source);
  return (tree: MarkdownNode, file: { value: unknown }) => {
    const source = String(file.value);
    let offset = 0;
    const lines = source.split('\n').map((raw) => {
      const line = { value: raw.replace(/\r$/, ''), start: offset, end: offset + raw.length };
      offset += raw.length + 1;
      return line;
    });
    const values = lines.map(line => line.value);
    const tables: { start: number; end: number; heading: string; rows: MdTableRow[] }[] = [];
    // 只考虑原解析器已经确认的顶层表格；围栏、缩进代码和引用中的示例不会进入此分支。
    for (const node of tree.children || []) {
      if (node.type !== 'table') continue;
      const index = lines.findIndex((line) => line.start === node.position?.start.offset);
      if (index < 0 || !isReleaseTableHeader(lines[index].value)
        || !isReleaseTableSeparator(lines[index + 1]?.value || '')) continue;
      let cursor = index + 2;
      let multiline = false;
      let valid = true;
      while (cursor < lines.length && lines[cursor].value.startsWith('|')) {
        const end = generatedRowEnd(values, cursor);
        if (end === cursor) {
          valid = (values[cursor].match(/(?<!\\)\|/g) || []).length !== 2;
          break;
        }
        multiline ||= end > cursor + 1;
        cursor = end;
      }
      if (!valid || (!multiline && !options.includeSingleLine) || cursor <= index + 2) continue;
      if (options.includeSingleLine && lines[cursor - 1].end < (node.position?.end.offset ?? 0)) continue;
      const block = lines.slice(index, cursor).map((line) => line.value).join('\n');
      const rows = parseCompleteMdTable(block);
      if (!rows.length) continue;
      tables.push({ start: lines[index].start, end: lines[cursor - 1].end, heading: lines[index].value.split('|')[1].trim(), rows });
    }
    if (!tables.length) return;

    const element = (tag: string, children: MarkdownNode[]): MarkdownNode => ({
      type: 'releaseGeneratedElement', data: { hName: tag }, children,
    });
    const field = (value: string): MarkdownNode => {
      const cell = element('td', parseFieldBlocks(value, parseFragment));
      cell.data = { ...cell.data, hProperties: { className: ['release-note-value'] } };
      return cell;
    };
    let marker = 'trace-ship-generated-table';
    while (source.includes(marker)) marker += '_';
    const placeholders = tables.map((_, index) => `<!--${marker}-${index}-->`);
    let prepared = source;
    for (let index = tables.length - 1; index >= 0; index--) {
      const table = tables[index];
      prepared = prepared.slice(0, table.start) + placeholders[index] + prepared.slice(table.end);
    }
    const restored = parse(prepared);
    // 先移除生成表块再收集定义，避免字段末尾围栏在原始整篇解析时吞掉表外引用。
    const parseFragment = createFragmentParser(parse, restored);
    const replace = (node: MarkdownNode) => {
      node.children = node.children?.map((child) => {
        const index = child.type === 'html' ? placeholders.indexOf(child.value || '') : -1;
        if (index >= 0) {
          return element('table', [
            element('thead', [element('tr', [tables[index].heading, '内容'].map((value) => element('th', [{ type: 'text', value }])))]),
            element('tbody', tables[index].rows.map((row) => element('tr', [
              element('td', [{ type: 'text', value: row.key }]), field(row.value),
            ]))),
          ]);
        }
        replace(child);
        return child;
      });
    };
    replace(restored);
    // 其余节点的位置来自同一份重解析源，字段局部位置已清除，避免空白恢复错误切片。
    file.value = prepared;
    return restored;
  };
}

/** 旧两列表格的续行缩进是字段内容，保留文本节点中被 Markdown 折叠的空白。 */
function rehypeFieldWhitespace() {
  return (tree: MarkdownNode, file: { value: unknown }) => {
    restoreFieldWhitespace(tree, String(file.value));
  };
}

const changeLabels = new Set(['变更内容', '更新内容', '变更说明', '更新说明', '功能更新', '修复内容']);

function nodeText(node?: MarkdownNode): string {
  return node?.value ?? node?.children?.map(nodeText).join('') ?? '';
}

function hasChangeContent(node: MarkdownNode): boolean {
  if (['html', 'definition', 'footnoteDefinition'].includes(node.type)) return false;
  return !!node.value?.trim() || ['image', 'imageReference', 'footnoteReference'].includes(node.type)
    || !!node.children?.some(hasChangeContent);
}

/** 在恢复生成表格后选取变更字段；沿用整篇引用定义和详情的安全渲染。 */
function remarkChangesOnly(this: { parse: (source: string) => MarkdownNode }) {
  return (tree: MarkdownNode, file: { value: unknown }) => {
    const changes: MarkdownNode[] = [];
    const definitions = documentDefinitions(tree);
    const source = String(file.value);
    const lines = source.split(/\r?\n/);
    const parseFragment = createFragmentParser(source => this.parse(source), tree);
    let consumedLines = 0;
    let incomplete = false;
    let sectionDepth = 0;
    for (const node of tree.children || []) {
      if (node.position?.start.line && node.position.start.line <= consumedLines) continue;
      if (node.type === 'definition' || node.type === 'footnoteDefinition') {
        continue;
      }
      if (node.type === 'heading' && node.depth && (!sectionDepth || node.depth <= sectionDepth)) {
        sectionDepth = changeLabels.has(nodeText(node).trim()) ? node.depth : 0;
        continue;
      }
      if (sectionDepth) {
        changes.push(node);
        continue;
      }
      const generated = node.data?.hName === 'table';
      if (!generated && node.type !== 'table') continue;
      const rows = (generated ? node.children?.[1]?.children : node.children?.slice(1)) || [];
      const header = generated ? node.children?.[0]?.children?.[0] : node.children?.[0];
      if (header?.children?.length !== 2 || !['项目', '字段'].includes(nodeText(header.children[0]).trim())
        || nodeText(header.children[1]).trim() !== '内容') continue;
      const headerLine = header.position?.start.line;
      const generatorHeader = headerLine && isReleaseTableHeader(lines[headerLine - 1]) && isReleaseTableSeparator(lines[headerLine] || '');
      for (const [index, row] of rows.entries()) {
        const cells = row.children || [];
        const firstLine = row.position?.start.line;
        if (firstLine && firstLine <= consumedLines) continue;
        if (!changeLabels.has(nodeText(cells[0]).trim())) continue;
        if (!generated) {
          // 混合表格不能整体恢复。仍逐行按生成器协议验证，保住独立闭合的多行字段。
          if (generatorHeader && firstLine) {
            const start = firstLine - 1;
            const end = generatedRowEnd(lines, start);
            if (end > start) {
              const [field] = parseCompleteMdTable(lines.slice(start, end).join('\n'));
              if (field) {
                changes.push(...parseFieldBlocks(field.value, parseFragment));
                consumedLines = end;
                continue;
              }
            }
          }
          // GFM 会把未闭合字段的续行拆成其他行。不能用第一行冒充完整字段。
          const raw = source.slice(row.position?.start.offset, row.position?.end.offset).trim();
          const next = rows[index + 1];
          const openField = raw.startsWith('|') && !/(?<!\\)\|$/.test(raw);
          // 只有表内紧邻的无分列续行会使本行含糊。空行后的新章节或引用定义已在表外。
          if (cells.length !== 2 || (openField && next?.children?.length === 1
            && !source.slice(next.position?.start.offset, next.position?.end.offset).trimStart().startsWith('|'))) {
            incomplete = true;
            continue;
          }
        }
        const value = cells[1].children || [];
        if (value.length) {
          changes.push(...(generated ? value : [{ type: 'paragraph', children: value }]));
        }
      }
    }
    if (incomplete) changes.push({ type: 'paragraph', children: [{ type: 'text', value: '部分变更字段边界不完整，请核对完整发布说明。' }] });
    tree.children = changes.some(hasChangeContent) ? [...definitions, ...changes] : [
      { type: 'paragraph', children: [{ type: 'text', value: '未找到可汇总的变更内容，可查看完整发布说明。' }] },
    ];
  };
}

/** 将保存的说明渲染为文档；宽表格在自身容器内滚动。 */
export function ReleaseMarkdown({ content, field = false, changesOnly = false }: { content: string; field?: boolean; changesOnly?: boolean }) {
  let source = content;
  // Markdown 表格可缩进至多三格；再多即为缩进代码。
  const firstLine = changesOnly ? content.replace(/^(?:[ \t]*\r?\n)+/, '').split('\n', 1)[0].replace(/^ {0,3}/, '').trimEnd() : '';
  if (firstLine.startsWith('|') && !isReleaseTableHeader(firstLine)) {
    // 与详情相同，仅在整篇可完整往返时为无表头的历史字段补上表头。
    const rows = parseCompleteMdTable(content);
    if (rows.length) source = buildMdTable(rows);
  }
  const instanceId = useId();
  const footnotePrefix = changesOnly ? 'release-' + instanceId + '-' : undefined;
  const footnoteLabel = footnotePrefix ? footnotePrefix + 'footnote-label' : 'footnote-label';
  return <div className="release-markdown">
    <Markdown remarkPlugins={[remarkGfm, [remarkGeneratedTables, { includeSingleLine: changesOnly }], remarkBreakTags, ...(changesOnly ? [remarkChangesOnly] : [])]}
      remarkRehypeOptions={{ clobberPrefix: footnotePrefix }} rehypePlugins={field ? [rehypeFieldWhitespace] : []} components={{
      table: ({ children }) => <div className="release-markdown-table" role="region" aria-label="发布说明表格" tabIndex={0}>
        <table>{children}</table>
      </div>,
      h2: ({ id, className, children }) => <h2 id={id === 'footnote-label' ? footnoteLabel : id} className={className}>{children}</h2>,
      a: ({ href, id, title, children, 'aria-label': label, 'aria-describedby': description }) =>
        <a href={href} id={id} title={title} aria-label={label} aria-describedby={description === 'footnote-label' ? footnoteLabel : description}
          target={href?.startsWith('#') ? undefined : '_blank'} rel="noopener noreferrer">{children}</a>,
    }}>{source}</Markdown>
  </div>;
}
