import sanitizeHtml from 'sanitize-html';
import type { CommentSanitizeArgs, CommentSanitized } from './types';

export class CommentBodySanitizer {
    private static readonly ALLOWED_TAGS = ['p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a', 'span'];
    private static readonly ALLOWED_SCHEMES = ['http', 'https', 'mailto'];
    private static readonly PLAIN_SPAN = 'plain';
    private static readonly ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' };

    private static readonly PARAGRAPH_OPEN = '<p>';
    private static readonly PARAGRAPH_CLOSE = '</p>';
    private static readonly LINE_BREAK = '<br />';
    private static readonly BLOCK_END = /<\/(?:p|li|blockquote|pre)>|<br \/>/g;
    private static readonly MENTION = /(<span data-type="mention" data-id="\d+" data-label="[^"]*" class="mention">)([^<]*)(?!<\/span>)<[\s\S]*?<\/span>/g;

    static sanitize(args: CommentSanitizeArgs): CommentSanitized {
        const first = CommentBodySanitizer.clean(args);
        // Markup put inside a mention is cut out; the second pass closes whatever the cut left open
        const trimmed = first.html.replace(CommentBodySanitizer.MENTION, '$1$2</span>');
        return trimmed === first.html ? first : CommentBodySanitizer.clean({ html: trimmed, mentionable: args.mentionable });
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
                a: (_tagName, attribs) => ({
                    tagName: 'a',
                    attribs: { ...(attribs.href ? { href: attribs.href } : {}), target: '_blank', rel: 'noopener noreferrer nofollow' },
                }),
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
