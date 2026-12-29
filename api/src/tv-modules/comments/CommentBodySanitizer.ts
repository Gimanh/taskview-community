import sanitizeHtml from 'sanitize-html';
import type { CommentImportedLinkArgs, CommentSanitizeArgs, CommentSanitizeImportedArgs, CommentSanitized } from './types';

export class CommentBodySanitizer {
    private static readonly ALLOWED_TAGS = ['p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a', 'span'];
    private static readonly IMPORTED_TAGS = [
        'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr',
    ];
    private static readonly ALLOWED_SCHEMES = ['http', 'https', 'mailto'];
    private static readonly ALLOWED_PROTOCOLS = ['http:', 'https:', 'mailto:'];
    private static readonly LINK_TARGET = { target: '_blank', rel: 'noopener noreferrer nofollow' };
    private static readonly SCHEME = /^[a-z][a-z0-9+.-]*:/i;
    private static readonly GITLAB_UPLOADS = '/uploads/';
    private static readonly PLAIN_SPAN = 'plain';
    private static readonly ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' };

    private static readonly PARAGRAPH_OPEN = '<p>';
    private static readonly PARAGRAPH_CLOSE = '</p>';
    private static readonly LINE_BREAK = '<br />';
    private static readonly BLOCK_END = /<\/(?:p|li|blockquote|pre|h[1-6]|tr|th|td)>|<br \/>|<hr \/>/g;
    private static readonly MENTION = /(<span data-type="mention" data-id="\d+" data-label="[^"]*" class="mention">)([^<]*)(?!<\/span>)<[\s\S]*?<\/span>/g;

    static sanitize(args: CommentSanitizeArgs): CommentSanitized {
        const first = CommentBodySanitizer.clean(args);
        // Markup put inside a mention is cut out; the second pass closes whatever the cut left open
        const trimmed = first.html.replace(CommentBodySanitizer.MENTION, '$1$2</span>');
        return trimmed === first.html ? first : CommentBodySanitizer.clean({ html: trimmed, mentionable: args.mentionable });
    }

    static sanitizeImported(args: CommentSanitizeImportedArgs): CommentSanitized {
        const cleaned = sanitizeHtml(args.html.replaceAll('\u0000', ''), {
            allowedTags: CommentBodySanitizer.IMPORTED_TAGS,
            allowedAttributes: { a: ['href', 'target', 'rel'] },
            allowedSchemes: CommentBodySanitizer.ALLOWED_SCHEMES,
            allowProtocolRelative: false,
            disallowedTagsMode: 'discard',
            transformTags: {
                a: (_tagName, attribs) => CommentBodySanitizer.importedLink({ href: attribs.href, links: args }),
                img: (_tagName, attribs): sanitizeHtml.Tag => {
                    const link = CommentBodySanitizer.importedLink({ href: attribs.src, links: args });
                    const name = attribs.alt?.trim() || CommentBodySanitizer.fileName(link.attribs.href);
                    return { ...link, text: name };
                },
            },
        });
        const html = CommentBodySanitizer.withoutTrailingBlank(cleaned);

        return {
            html,
            htmlLength: html.length,
            text: CommentBodySanitizer.searchableText(html),
            textLength: CommentBodySanitizer.plainText(html).trim().length,
            mentionedUserIds: [],
        };
    }

    private static importedLink(args: CommentImportedLinkArgs): sanitizeHtml.Tag {
        const href = CommentBodySanitizer.resolveImportedHref(args);
        return { tagName: 'a', attribs: { ...(href ? { href } : {}), ...CommentBodySanitizer.LINK_TARGET } };
    }

    private static resolveImportedHref(args: CommentImportedLinkArgs): string | null {
        const raw = (args.href ?? '').trim();
        if (raw === '' || raw.startsWith('//')) return null;
        try {
            if (CommentBodySanitizer.SCHEME.test(raw)) return CommentBodySanitizer.absoluteHref(raw);
            const { linkBase, projectLinkBase } = args.links;
            const resolved = raw.startsWith('/')
                ? new URL(
                    raw.replace(/^\/+/, ''),
                    projectLinkBase && raw.startsWith(CommentBodySanitizer.GITLAB_UPLOADS) ? projectLinkBase : `${new URL(linkBase).origin}/`,
                )
                : new URL(raw, linkBase);
            return CommentBodySanitizer.ALLOWED_PROTOCOLS.includes(resolved.protocol) ? resolved.href : null;
        } catch {
            return null;
        }
    }

    private static ownHref(href: string | undefined): string | null {
        const raw = (href ?? '').trim();
        if (raw === '') return null;
        return CommentBodySanitizer.SCHEME.test(raw) ? CommentBodySanitizer.absoluteHref(raw) : raw;
    }

    // http and https need their //: a browser resolves "https:/path" against the page it is on
    private static absoluteHref(raw: string): string | null {
        if (/^https?:/i.test(raw) && !/^https?:\/\//i.test(raw)) return null;
        try {
            const url = new URL(raw);
            return CommentBodySanitizer.ALLOWED_PROTOCOLS.includes(url.protocol) ? url.href : null;
        } catch {
            return null;
        }
    }

    private static fileName(href: string | undefined): string {
        if (!href) return '';
        try {
            const segments = new URL(href).pathname.split('/').filter(Boolean);
            return decodeURIComponent(segments[segments.length - 1] ?? '') || href;
        } catch {
            return href;
        }
    }

    private static clean(args: CommentSanitizeArgs): CommentSanitized {
        const mentioned = new Set<number>();


        const cleaned = sanitizeHtml(args.html.replaceAll('\u0000', ''), {
            allowedTags: CommentBodySanitizer.ALLOWED_TAGS,
            allowedAttributes: {
                a: ['href', 'target', 'rel'],
                span: ['data-type', 'data-id', 'data-label', 'class'],
            },
            allowedSchemes: CommentBodySanitizer.ALLOWED_SCHEMES,
            allowProtocolRelative: false,
            disallowedTagsMode: 'discard',
            transformTags: {
                a: (_tagName, attribs) => {
                    const href = CommentBodySanitizer.ownHref(attribs.href);
                    return { tagName: 'a', attribs: { ...(href ? { href } : {}), target: '_blank', rel: 'noopener noreferrer nofollow' } };
                },
                span: (_tagName, attribs): sanitizeHtml.Tag => {
                    const userId = Number(attribs['data-id']);
                    const name = attribs['data-type'] === 'mention' ? args.mentionable.get(userId) : undefined;
                    if (name === undefined) return { tagName: 'span', attribs: { 'data-type': CommentBodySanitizer.PLAIN_SPAN } };
                    mentioned.add(userId);
                    // The label always comes from the server: a client cannot show another name for the id it mentions
                    return {
                        tagName: 'span',
                        attribs: { 'data-type': 'mention', 'data-id': String(userId), 'data-label': name, class: 'mention' },
                        text: `@${name}`,
                    };
                },
            },
            exclusiveFilter: (frame) =>
                frame.tag === 'span' && frame.attribs['data-type'] === CommentBodySanitizer.PLAIN_SPAN ? 'excludeTag' : false,
        });
        const html = CommentBodySanitizer.withoutTrailingBlank(cleaned);

        return {
            html,
            htmlLength: html.length,
            text: CommentBodySanitizer.searchableText(html),
            textLength: CommentBodySanitizer.plainText(html).trim().length,
            mentionedUserIds: [...mentioned],
        };
    }

    private static withoutTrailingBlank(html: string): string {
        let result = html.trimEnd();
        while (result.endsWith(CommentBodySanitizer.PARAGRAPH_CLOSE)) {
            const open = result.lastIndexOf(CommentBodySanitizer.PARAGRAPH_OPEN);
            if (open === -1) break;
            const inner = result.slice(open + CommentBodySanitizer.PARAGRAPH_OPEN.length, result.length - CommentBodySanitizer.PARAGRAPH_CLOSE.length);
            if (inner.replaceAll(CommentBodySanitizer.LINE_BREAK, '').trim() !== '') break;
            result = result.slice(0, open).trimEnd();
        }
        const lastBreak = `${CommentBodySanitizer.LINE_BREAK}${CommentBodySanitizer.PARAGRAPH_CLOSE}`;
        if (result.endsWith(lastBreak)) result = `${result.slice(0, result.length - lastBreak.length)}${CommentBodySanitizer.PARAGRAPH_CLOSE}`;
        return result.trim();
    }

    private static searchableText(html: string): string {
        const spaced = html.replace(CommentBodySanitizer.BLOCK_END, '$& ');
        return CommentBodySanitizer.plainText(spaced).replace(/\s+/g, ' ').trim();
    }

    private static plainText(html: string): string {
        const text = sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} });
        return text.replace(/&(amp|lt|gt|quot);/g, (entity) => CommentBodySanitizer.ENTITIES[entity]);
    }
}
