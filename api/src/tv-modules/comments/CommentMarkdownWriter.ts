import { Parser } from 'htmlparser2';
import { CommentPublicName } from './CommentPublicName';
import type {
    CommentMarkdownElement,
    CommentMarkdownElementArgs,
    CommentMarkdownLinkArgs,
    CommentMarkdownNode,
    CommentMarkdownPrefixArgs,
    CommentMarkdownRenderArgs,
    CommentMarkdownWrapArgs,
    CommentMarkdownWriteArgs,
} from './types';

export class CommentMarkdownWriter {
    private static readonly VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'wbr']);
    private static readonly CONTAINER_TAGS = new Set(['div', 'section', 'article', 'table', 'thead', 'tbody', 'tfoot']);
    private static readonly TEXT_BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr']);
    private static readonly BLOCK_TAGS = new Set([
        ...CommentMarkdownWriter.CONTAINER_TAGS,
        ...CommentMarkdownWriter.TEXT_BLOCK_TAGS,
        'blockquote',
        'pre',
        'ul',
        'ol',
        'li',
        'hr',
    ]);
    private static readonly LINK_PROTOCOLS = ['http:', 'https:', 'mailto:'];
    private static readonly SPECIAL = /[\\`*_~[\]|]/g;
    private static readonly ENTITY_LIKE = /&(?=#?[a-zA-Z0-9]+;)/g;
    // An @ inside a word (an address, not a mention) is broken up so the provider neither links nor pings it
    private static readonly INNER_AT = /(?<=\S)@(?!\u200B)/g;
    private static readonly ZERO_WIDTH_SPACE = '\u200B';
    private static readonly LINE_START = /(^|\n)([ \t]*)([-+#=]|\d+\.(?=\s|$))/g;
    private static readonly UNSAFE_IN_HREF = /[\s()<>\\]/g;
    private static readonly QUICK_ACTION = /^([ \t]*)\//gm;
    private static readonly HORIZONTAL_RULE = '---';

    static write(args: CommentMarkdownWriteArgs): string {
        return CommentMarkdownWriter.blocks(args).join('\n\n');
    }

    static blocks(args: CommentMarkdownWriteArgs): string[] {
        return CommentMarkdownWriter.renderBlocks({
            nodes: CommentMarkdownWriter.parse(args.html),
            mentionLogins: args.mentionLogins,
            quickActions: args.provider === 'gitlab',
        });
    }

    private static parse(html: string): CommentMarkdownNode[] {
        const root: CommentMarkdownElement = { tag: '#root', attrs: {}, children: [] };
        const stack: CommentMarkdownElement[] = [root];
        const parser = new Parser(
            {
                onopentag: (name, attrs) => {
                    const element: CommentMarkdownElement = { tag: name, attrs, children: [] };
                    stack[stack.length - 1].children.push(element);
                    if (!CommentMarkdownWriter.VOID_TAGS.has(name)) stack.push(element);
                },
                ontext: (text) => {
                    stack[stack.length - 1].children.push(text);
                },
                onclosetag: (name) => {
                    if (CommentMarkdownWriter.VOID_TAGS.has(name)) return;
                    for (let index = stack.length - 1; index > 0; index--) {
                        if (stack[index].tag === name) {
                            stack.length = index;
                            return;
                        }
                    }
                },
            },
            { decodeEntities: true },
        );
        parser.write(html);
        parser.end();
        return root.children;
    }

    private static renderBlocks(args: CommentMarkdownRenderArgs): string[] {
        const blocks: string[] = [];
        let inline: CommentMarkdownNode[] = [];
        const flush = () => {
            const text = CommentMarkdownWriter.textBlock({ ...args, nodes: inline });
            if (text !== '') blocks.push(text);
            inline = [];
        };
        for (const node of args.nodes) {
            if (typeof node !== 'string' && CommentMarkdownWriter.BLOCK_TAGS.has(node.tag)) {
                flush();
                blocks.push(...CommentMarkdownWriter.renderBlock({ element: node, mentionLogins: args.mentionLogins, quickActions: args.quickActions }));
            } else {
                inline.push(node);
            }
        }
        flush();
        return blocks;
    }

    private static renderBlock(args: CommentMarkdownElementArgs): string[] {
        const { element, mentionLogins, quickActions } = args;
        const { tag, children } = element;
        if (tag === 'hr') return [CommentMarkdownWriter.HORIZONTAL_RULE];
        if (tag === 'pre') return [CommentMarkdownWriter.codeBlock(CommentMarkdownWriter.textOf(children))];
        if (tag === 'blockquote') {
            const inner = CommentMarkdownWriter.renderBlocks({ nodes: children, mentionLogins, quickActions }).join('\n\n');
            return inner === '' ? [] : [CommentMarkdownWriter.prefixLines({ text: inner, first: '> ', rest: '> ' })];
        }
        if (tag === 'ul' || tag === 'ol') return CommentMarkdownWriter.list(args);
        if (tag === 'li' || CommentMarkdownWriter.CONTAINER_TAGS.has(tag)) return CommentMarkdownWriter.renderBlocks({ nodes: children, mentionLogins, quickActions });
        const text = CommentMarkdownWriter.textBlock({ nodes: children, mentionLogins, quickActions });
        return text === '' ? [] : [text];
    }

    private static list(args: CommentMarkdownElementArgs): string[] {
        const ordered = args.element.tag === 'ol';
        const start = Number(args.element.attrs.start);
        let number = Number.isInteger(start) && start > 0 ? start : 1;
        const items: string[] = [];
        for (const child of args.element.children) {
            if (typeof child === 'string' || child.tag !== 'li') continue;
            const marker = ordered ? `${number++}. ` : '- ';
            const content = CommentMarkdownWriter.renderBlocks({ nodes: child.children, mentionLogins: args.mentionLogins, quickActions: args.quickActions }).join('\n');
            items.push(CommentMarkdownWriter.prefixLines({ text: content, first: marker, rest: ' '.repeat(marker.length) }));
        }
        return items.length === 0 ? [] : [items.join('\n')];
    }

    // Text of a non-code block. On GitLab a line that starts with / would run as a quick action with the integration's rights
    private static textBlock(args: CommentMarkdownRenderArgs): string {
        const text = CommentMarkdownWriter.renderInline(args).trim();
        return args.quickActions ? text.replace(CommentMarkdownWriter.QUICK_ACTION, '$1\\/') : text;
    }

    private static renderInline(args: CommentMarkdownRenderArgs): string {
        return args.nodes
            .map((node) =>
                typeof node === 'string'
                    ? CommentMarkdownWriter.escapeText(node.replace(/\s+/g, ' '))
                    : CommentMarkdownWriter.renderInlineElement({ element: node, mentionLogins: args.mentionLogins, quickActions: args.quickActions }),
            )
            .join('');
    }

    private static renderInlineElement(args: CommentMarkdownElementArgs): string {
        const { element, mentionLogins, quickActions } = args;
        const inner = () => CommentMarkdownWriter.renderInline({ nodes: element.children, mentionLogins, quickActions });
        switch (element.tag) {
            case 'br':
                return '\n';
            case 'strong':
            case 'b':
                return CommentMarkdownWriter.wrap({ content: inner(), marker: '**' });
            case 'em':
            case 'i':
                return CommentMarkdownWriter.wrap({ content: inner(), marker: '_' });
            case 's':
            case 'del':
                return CommentMarkdownWriter.wrap({ content: inner(), marker: '~~' });
            case 'code':
                return CommentMarkdownWriter.inlineCode(CommentMarkdownWriter.textOf(element.children));
            case 'a':
                return CommentMarkdownWriter.link({ text: inner(), href: element.attrs.href });
            case 'span':
                return element.attrs['data-type'] === 'mention' ? CommentMarkdownWriter.mention({ element, mentionLogins, quickActions }) : inner();
            default:
                return inner();
        }
    }

    private static mention(args: CommentMarkdownElementArgs): string {
        const userId = Number(args.element.attrs['data-id']);
        const login = Number.isInteger(userId) ? args.mentionLogins.get(userId) : undefined;
        return CommentMarkdownWriter.escapeText(CommentPublicName.of({ login }));
    }

    private static wrap(args: CommentMarkdownWrapArgs): string {
        const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(args.content);
        if (!match || match[2] === '') return args.content;
        return `${match[1]}${args.marker}${match[2]}${args.marker}${match[3]}`;
    }

    static link(args: CommentMarkdownLinkArgs): string {
        const href = (args.href ?? '').trim();
        let protocol: string;
        try {
            protocol = new URL(href).protocol;
        } catch {
            return args.text;
        }
        if (!CommentMarkdownWriter.LINK_PROTOCOLS.includes(protocol)) return args.text;
        const safeHref = href.replace(CommentMarkdownWriter.UNSAFE_IN_HREF, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
        return `[${args.text.trim() === '' ? CommentMarkdownWriter.escapeText(href) : args.text}](${safeHref})`;
    }

    private static inlineCode(raw: string): string {
        const code = raw.replace(/\r?\n/g, ' ');
        if (code === '') return '';
        const fence = '`'.repeat(CommentMarkdownWriter.longestBacktickRun(code) + 1);
        const padding = code.includes('`') ? ' ' : '';
        return `${fence}${padding}${code}${padding}${fence}`;
    }

    private static codeBlock(code: string): string {
        const content = code.endsWith('\n') ? code.slice(0, -1) : code;
        const fence = '`'.repeat(Math.max(3, CommentMarkdownWriter.longestBacktickRun(content) + 1));
        return `${fence}\n${content}\n${fence}`;
    }

    private static longestBacktickRun(text: string): number {
        return Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
    }

    private static textOf(nodes: CommentMarkdownNode[]): string {
        return nodes.map((node) => (typeof node === 'string' ? node : CommentMarkdownWriter.textOf(node.children))).join('');
    }

    static escapeText(text: string): string {
        return text
            .replace(CommentMarkdownWriter.SPECIAL, '\\$&')
            .replace(CommentMarkdownWriter.ENTITY_LIKE, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(CommentMarkdownWriter.INNER_AT, `@${CommentMarkdownWriter.ZERO_WIDTH_SPACE}`)
            .replace(CommentMarkdownWriter.LINE_START, (_match, start: string, indent: string, token: string) =>
                `${start}${indent}${token.endsWith('.') ? `${token.slice(0, -1)}\\.` : `\\${token}`}`,
            );
    }

    private static prefixLines(args: CommentMarkdownPrefixArgs): string {
        return args.text
            .split('\n')
            .map((line, index) => {
                const prefix = index === 0 ? args.first : args.rest;
                return line === '' ? prefix.trimEnd() : `${prefix}${line}`;
            })
            .join('\n');
    }
}
