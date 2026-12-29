import MarkdownIt from 'markdown-it';
import { CommentBodySanitizer } from './CommentBodySanitizer';
import { CommentPublicName } from './CommentPublicName';
import {
    COMMENT_MARKUP_FACTOR,
    type CommentAvatarArgs,
    type CommentImportBlock,
    type CommentImportCutBlockArgs,
    type CommentImportCutTextArgs,
    type CommentImportFitArgs,
    type CommentImportFitsArgs,
    type CommentImportFormatArgs,
    type CommentImportFormatted,
    type CommentImportLinks,
    type CommentImportSanitizeArgs,
    type CommentSanitized,
} from './types';

export class CommentImportFormatter {
    private static readonly LOGIN_MAX_LENGTH = 255;
    private static readonly AVATAR_MAX_LENGTH = 2048;
    private static readonly FALLBACK_LOGIN = 'ghost';
    // Overrides and isolates that could make a login read as something else
    private static readonly BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069\u200E\u200F]/g;
    private static readonly GRAVATAR_HOSTS = ['secure.gravatar.com', 'www.gravatar.com'];
    private static readonly GITHUB_HOST = 'github.com';
    private static readonly GITHUB_AVATAR_HOST = 'avatars.githubusercontent.com';
    private static readonly CODE_TOKENS = ['fence', 'code_block'];
    private static readonly renderer = CommentImportFormatter.createRenderer();

    static format(args: CommentImportFormatArgs): CommentImportFormatted {
        const { maxBodyLength } = args;
        const links: CommentImportLinks = {
            linkBase: args.linkBase,
            projectLinkBase: args.provider === 'gitlab' ? args.projectLinkBase : null,
        };
        const markdown = args.markdown.replaceAll('\u0000', '');
        const rawLimit = maxBodyLength * COMMENT_MARKUP_FACTOR;
        const rawCut = markdown.length > rawLimit;
        const blocks = CommentImportFormatter.blocks(rawCut ? markdown.slice(0, rawLimit) : markdown);

        const whole = CommentImportFormatter.sanitize({ html: blocks.map((block) => block.html).join(''), links });
        if (CommentImportFormatter.fits({ sanitized: whole, maxBodyLength })) {
            return { html: whole.html, text: whole.text, truncated: rawCut };
        }

        const fitting = CommentImportFormatter.largestFittingPrefix({ blocks, links, maxBodyLength });
        if (fitting) return { html: fitting.html, text: fitting.text, truncated: true };

        const cut = CommentImportFormatter.cutFirstBlock({ block: blocks[0], links, maxBodyLength });
        return { html: cut.html, text: cut.text, truncated: true };
    }

    static normalizeLogin(raw: string | null | undefined): string {
        const login = CommentPublicName.withoutControlCharacters(raw ?? '')
            .replace(CommentImportFormatter.BIDI_CONTROLS, '')
            .slice(0, CommentImportFormatter.LOGIN_MAX_LENGTH);
        return login === '' ? CommentImportFormatter.FALLBACK_LOGIN : login;
    }

    // Avatars load straight into every viewer's browser, so only the provider's own hosts and Gravatar qualify
    static normalizeAvatar(args: CommentAvatarArgs): string | null {
        const { url } = args;
        if (typeof url !== 'string' || url.length > CommentImportFormatter.AVATAR_MAX_LENGTH) return null;
        let parsed: URL;
        let base: URL;
        try {
            parsed = new URL(url);
            base = new URL(args.baseUrl);
        } catch {
            return null;
        }
        if (parsed.username !== '' || parsed.password !== '') return null;

        const host = parsed.hostname;
        const gravatar = CommentImportFormatter.GRAVATAR_HOSTS.includes(host);
        const githubAvatar = host === CommentImportFormatter.GITHUB_AVATAR_HOST && base.hostname === CommentImportFormatter.GITHUB_HOST;
        const providerHost = host === base.hostname;
        if (!gravatar && !githubAvatar && !providerHost) return null;

        if (parsed.protocol === 'https:') return url;
        if (parsed.protocol !== 'http:') return null;
        if (gravatar) {
            parsed.protocol = 'https:';
            return parsed.href;
        }
        return providerHost && base.protocol === 'http:' ? url : null;
    }

    private static createRenderer(): InstanceType<typeof MarkdownIt> {
        const markdown = new MarkdownIt({ html: true, linkify: true, breaks: true });
        const validate = markdown.validateLink.bind(markdown);
        const normalize = markdown.normalizeLink.bind(markdown);
        markdown.normalizeLink = (url) => {
            const normalized = normalize(url);
            return validate(normalized) ? normalized : '';
        };
        markdown.validateLink = () => true;
        markdown.renderer.rules.s_open = () => '<del>';
        markdown.renderer.rules.s_close = () => '</del>';
        return markdown;
    }

    private static blocks(markdown: string): CommentImportBlock[] {
        const { renderer } = CommentImportFormatter;
        const env = {};
        const groups: CommentImportBlock['tokens'][] = [];
        let current: CommentImportBlock['tokens'] = [];
        for (const token of renderer.parse(markdown, env)) {
            current.push(token);
            if (token.level === 0 && token.nesting <= 0) {
                groups.push(current);
                current = [];
            }
        }
        if (current.length > 0) groups.push(current);
        return groups.map((tokens) => ({ tokens, html: renderer.renderer.render(tokens, renderer.options, env) }));
    }

    private static largestFittingPrefix(args: CommentImportFitArgs): CommentSanitized | null {
        let low = 0;
        let high = args.blocks.length - 1;
        let best: CommentSanitized | null = null;
        while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            const candidate = CommentImportFormatter.sanitize({
                html: args.blocks.slice(0, middle).map((block) => block.html).join(''),
                links: args.links,
            });
            if (CommentImportFormatter.fits({ sanitized: candidate, maxBodyLength: args.maxBodyLength })) {
                low = middle;
                best = candidate;
            } else {
                high = middle - 1;
            }
        }
        if (low === 0) return null;
        return best ?? CommentImportFormatter.sanitize({ html: args.blocks.slice(0, low).map((block) => block.html).join(''), links: args.links });
    }

    private static cutFirstBlock(args: CommentImportCutBlockArgs): CommentSanitized {
        const { block, links, maxBodyLength } = args;
        const code = CommentImportFormatter.CODE_TOKENS.includes(block.tokens[0]?.type ?? '');
        const text = code
            ? (block.tokens[0]?.content ?? '')
            : CommentImportFormatter.sanitize({ html: block.html, links }).text;
        const escapeHtml = CommentImportFormatter.renderer.utils.escapeHtml;

        let limit = maxBodyLength;
        let result: CommentSanitized;
        do {
            const piece = CommentImportFormatter.cutText({ text, limit });
            const html = code ? `<pre><code>${escapeHtml(piece)}</code></pre>` : `<p>${escapeHtml(piece)}</p>`;
            result = CommentImportFormatter.sanitize({ html, links });
            limit = Math.floor(limit * 0.9);
        } while (!CommentImportFormatter.fits({ sanitized: result, maxBodyLength }) && limit > 0);
        return result;
    }

    private static cutText(args: CommentImportCutTextArgs): string {
        if (args.text.length <= args.limit) return args.text;
        const head = args.text.slice(0, args.limit + 1);
        const boundary = Math.max(head.lastIndexOf(' '), head.lastIndexOf('\n'));
        return (boundary > 0 ? head.slice(0, boundary) : args.text.slice(0, args.limit)).trimEnd();
    }

    private static sanitize(args: CommentImportSanitizeArgs): CommentSanitized {
        return CommentBodySanitizer.sanitizeImported({ html: args.html, ...args.links });
    }

    private static fits(args: CommentImportFitsArgs): boolean {
        return args.sanitized.textLength <= args.maxBodyLength && args.sanitized.htmlLength <= args.maxBodyLength * COMMENT_MARKUP_FACTOR;
    }
}
