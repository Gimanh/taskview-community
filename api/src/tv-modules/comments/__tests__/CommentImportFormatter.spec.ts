import { afterEach, describe, expect, it } from 'vitest';
import { CommentBodySanitizer } from '../CommentBodySanitizer';
import { CommentImportFormatter } from '../CommentImportFormatter';
import { COMMENT_MARKUP_FACTOR } from '../types';

type Provider = 'github' | 'gitlab' | 'gitea';
type FormatCase = { markdown: string; provider?: Provider; maxBodyLength?: number; linkBase?: string; projectLinkBase?: string };

const GITHUB_LINK_BASE = 'https://github.com/o/r/issues/1';
const GITLAB_PROJECT_BASE = 'https://gitlab.test/g/r/';
const FORBIDDEN = /<(script|img|iframe|style|svg|math|object|embed|form|input|button|link|meta|base|span|details)\b|\son\w+\s*=|\sstyle\s*=|javascript:|vbscript:|href="\s*data:|srcdoc|data-id/i;

const format = (args: FormatCase) =>
    CommentImportFormatter.format({
        markdown: args.markdown,
        provider: args.provider ?? 'github',
        maxBodyLength: args.maxBodyLength ?? 5000,
        linkBase: args.linkBase ?? GITHUB_LINK_BASE,
        projectLinkBase: args.projectLinkBase ?? 'https://github.com/o/r/',
    });
const sanitizeAgain = (html: string, args: FormatCase = { markdown: '' }) =>
    CommentBodySanitizer.sanitizeImported({
        html,
        linkBase: args.linkBase ?? GITHUB_LINK_BASE,
        projectLinkBase: args.projectLinkBase ?? 'https://github.com/o/r/',
    }).html;
const login = (raw: string) => CommentImportFormatter.normalizeLogin(raw);
const avatar = (url: string, baseUrl = 'https://github.com') => CommentImportFormatter.normalizeAvatar({ url, baseUrl });

const textOf = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"');
const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
const balanced = (html: string, tag: string) =>
    (html.match(new RegExp(`<${tag}[\\s>]`, 'g')) ?? []).length === (html.match(new RegExp(`</${tag}>`, 'g')) ?? []).length;

const RICH = [
    '# H1',
    '',
    '### H3',
    '',
    '- a',
    '- b',
    '',
    '1. x',
    '',
    '```',
    'const a = 1',
    '```',
    '',
    '[l](https://x.test)',
    '',
    '> q',
    '',
    '~~s~~',
    '',
    '| h1 | h2 |',
    '| -- | -- |',
    '| c1 | c2 |',
    '',
    '---',
].join('\n');

const XSS_VECTORS = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '[x](javascript:alert(1))',
    '[x](JaVaScRiPt:alert(1))',
    '[x](data:text/html,<b>)',
    '<a href="vbscript:x">v</a>',
    '<a href="  javascript:x">j</a>',
    '<svg onload=alert(1)></svg>',
    '<iframe src="https://evil.test"></iframe>',
    '<style>p{color:red}</style>',
    '<p style="color:red" onclick="x()">p</p>',
    '<details open ontoggle=alert(1)>d</details>',
];

const outputsForInvariant: Array<{ html: string; args: FormatCase }> = [];
const remember = (args: FormatCase) => {
    const result = format(args);
    outputsForInvariant.push({ html: result.html, args });
    return result;
};

describe('CommentImportFormatter', () => {
    afterEach(() => {
        delete process.env.GITHUB_BASE_URL;
    });

    describe('Markdown rendering', () => {
        it('T-1 renders headings, lists, code, links, quotes, strikethrough, tables and rules', () => {
            const result = remember({ markdown: RICH });
            expect(result.truncated).toBe(false);
            for (const fragment of ['<h1>', '<h3>', '<ul>', '<li>', '<ol>', '<pre><code', '<blockquote>', '<del>', '<table>', '<th>', '<td>', '<hr']) {
                expect(result.html).toContain(fragment);
            }
            expect(result.html).toContain('<a href="https://x.test/" target="_blank" rel="noopener noreferrer nofollow">l</a>');
        });

        it('T-7 turns a bare URL into a link and a single newline into a line break', () => {
            const result = remember({ markdown: 'see https://x.test/page\nnext line' });
            expect(result.html).toContain('href="https://x.test/page"');
            expect(result.html).toMatch(/<br\s*\/?>/);
        });

        it('T-18 keeps words of headings, tables and rules apart in the searchable text', () => {
            const result = format({ markdown: '## Title\n\n| a | b |\n| - | - |\n| c | d |\n\n---\n\nend' });
            const words = result.text.split(/\s+/).filter(Boolean);
            expect(words).toEqual(expect.arrayContaining(['Title', 'a', 'b', 'c', 'd', 'end']));
            expect(result.text).not.toMatch(/Titlea|bc|dend/);
        });
    });

    describe('unsafe markup', () => {
        it.each(XSS_VECTORS)('T-2 removes everything active from %j', (markdown) => {
            const result = remember({ markdown });
            expect(result.html).not.toMatch(FORBIDDEN);
            for (const href of hrefs(result.html)) expect(href).toMatch(/^(https?:|mailto:)/);
        });

        it('T-6 never keeps a TaskView mention: the span goes, its text stays', () => {
            const result = remember({ markdown: '<span data-type="mention" data-id="1" data-label="x" class="mention">@x</span> @owner-login' });
            expect(result.html).not.toContain('<span');
            expect(result.html).not.toContain('data-id');
            expect(textOf(result.html)).toContain('@x @owner-login');
        });

        it('T-13 leaves well-formed output when an unclosed javascript link is cut by the raw cap', () => {
            const maxBodyLength = 50;
            const prefix = 'a'.repeat(maxBodyLength * COMMENT_MARKUP_FACTOR - 12);
            const result = remember({ markdown: `${prefix}<a href="javascript:alert(document.cookie)">x</a>`, maxBodyLength });
            expect(result.html).not.toContain('javascript:');
            expect(balanced(result.html, 'a')).toBe(true);
            expect(balanced(result.html, 'p')).toBe(true);
        });
    });

    describe('images become links', () => {
        it('T-4 turns Markdown and raw images into links and never emits an image', () => {
            const markdownImage = remember({ markdown: '![alt](https://x.test/a.png)' });
            expect(markdownImage.html).toMatch(/<a href="https:\/\/x\.test\/a\.png"[^>]*>alt<\/a>/);

            const unnamed = remember({ markdown: '![](https://x.test/files/pic.jpg)' });
            expect(unnamed.html).toMatch(/<a href="https:\/\/x\.test\/files\/pic\.jpg"[^>]*>pic\.jpg<\/a>/);

            const raw = remember({ markdown: '<img src="https://x.test/b.png" alt="b">' });
            expect(raw.html).toMatch(/<a href="https:\/\/x\.test\/b\.png"[^>]*>b<\/a>/);

            const hostile = remember({ markdown: '<img src="javascript:alert(1)" alt="c">' });
            expect(hostile.html).not.toContain('javascript:');

            for (const result of [markdownImage, unnamed, raw, hostile]) expect(result.html).not.toContain('<img');
        });
    });

    describe('relative links', () => {
        it('T-5 resolves GitLab uploads against the project and other relatives against the provider', () => {
            const gitlab = remember({
                markdown: '[f](/uploads/abc/f.txt)',
                provider: 'gitlab',
                linkBase: 'https://gitlab.test/g/r/-/issues/1',
                projectLinkBase: GITLAB_PROJECT_BASE,
            });
            expect(hrefs(gitlab.html)).toEqual(['https://gitlab.test/g/r/uploads/abc/f.txt']);

            const root = remember({ markdown: '[x](/logout)' });
            expect(hrefs(root.html)).toEqual(['https://github.com/logout']);

            for (const markdown of ['[d](docs/a.md)', '[f](#frag)']) {
                const relative = remember({ markdown });
                expect(hrefs(relative.html)).toHaveLength(1);
                expect(hrefs(relative.html)[0]).toMatch(/^https:\/\/github\.com\//);
            }

            const protocolRelative = remember({ markdown: '[e](//evil.example/a)' });
            expect(hrefs(protocolRelative.html)).toEqual([]);
            expect(protocolRelative.html).not.toContain('evil.example/a"');

            for (const { html } of outputsForInvariant) for (const href of hrefs(html)) expect(href.startsWith('/')).toBe(false);
        });

        it('T-5 B14 drops http: and https: links without // instead of resolving them, and normalises the rest', () => {
            for (const markdown of ['[r](https:relative)', '[e](http:evil.example)', '[s](https:/one-slash.example)', '<a href="https:relative">a</a>', '<a href="HTTPS:x">b</a>']) {
                const result = remember({ markdown });
                expect(hrefs(result.html), markdown).toEqual([]);
                expect(result.html).not.toMatch(/href="[^"]*(relative|evil\.example|one-slash|HTTPS:x)/);
            }
            const normal = remember({ markdown: '[n](HTTPS://Example.TEST/a/../b?q=1#f)' });
            expect(hrefs(normal.html)).toEqual(['https://example.test/b?q=1#f']);
        });
    });

    describe('long comments', () => {
        it('T-8 cuts on a paragraph boundary and marks the body truncated, with no continuation text stored', () => {
            const paragraphs = Array.from({ length: 10 }, (_, i) => `${String(i).padEnd(49, 'x')}.`).join('\n\n');
            const result = remember({ markdown: paragraphs, maxBodyLength: 200 });
            expect(result.truncated).toBe(true);
            expect(result.html.endsWith('</p>')).toBe(true);
            expect(textOf(result.html).replace(/\s/g, '').length).toBeLessThanOrEqual(200);
            expect(result.html.toLowerCase()).not.toContain('continued');
        });

        it('T-9 leaves a code block or a list that straddles the limit out whole', () => {
            const code = remember({ markdown: `${'p'.repeat(150)}\n\n\`\`\`\n${'c'.repeat(100)}\n\`\`\``, maxBodyLength: 200 });
            expect(code.truncated).toBe(true);
            expect(code.html).not.toContain('<pre');
            expect(balanced(code.html, 'code')).toBe(true);

            const list = remember({ markdown: `${'p'.repeat(150)}\n\n- ${'a'.repeat(30)}\n- ${'b'.repeat(30)}`, maxBodyLength: 200 });
            expect(list.truncated).toBe(true);
            expect(list.html).not.toContain('<ul');
        });

        it('T-10 cuts a first block that alone is too long at whitespace, escaped and well-formed', () => {
            const words = remember({ markdown: Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ') + ' <b>', maxBodyLength: 200 });
            expect(words.truncated).toBe(true);
            expect(words.html.startsWith('<p>')).toBe(true);
            expect(words.html.endsWith('</p>')).toBe(true);
            expect(textOf(words.html).length).toBeLessThanOrEqual(200);
            expect(textOf(words.html).trim()).toMatch(/\bword\d+$/);

            const code = remember({ markdown: `\`\`\`\n${'<i>x</i> '.repeat(60)}\n\`\`\``, maxBodyLength: 200 });
            expect(code.truncated).toBe(true);
            expect(code.html).toMatch(/^<pre><code[^>]*>/);
            expect(code.html).not.toContain('<i>');
            expect(balanced(code.html, 'pre')).toBe(true);

            const word = remember({ markdown: 'w'.repeat(300), maxBodyLength: 200 });
            expect(word.truncated).toBe(true);
            expect(textOf(word.html).length).toBeLessThanOrEqual(200);
            expect(balanced(word.html, 'p')).toBe(true);
        });

        it('T-11 cuts exactly above the limit, counting text and not markup', () => {
            expect(format({ markdown: 'a'.repeat(200), maxBodyLength: 200 }).truncated).toBe(false);
            expect(format({ markdown: 'a'.repeat(199), maxBodyLength: 200 }).truncated).toBe(false);
            expect(format({ markdown: 'a'.repeat(201), maxBodyLength: 200 }).truncated).toBe(true);

            const heavy = remember({ markdown: Array.from({ length: 40 }, () => '[a](https://x.test/a/b/c/d/e/f)').join(' '), maxBodyLength: 100 });
            expect(heavy.truncated).toBe(true);
            expect(heavy.html.length).toBeLessThanOrEqual(100 * 6);
        });

        it.each([
            ['plain words', 'a '.repeat(500_000)],
            ['open brackets', '['.repeat(1_000_000)],
            ['asterisks', '*'.repeat(1_000_000)],
            ['nested quotes', '>'.repeat(100_000) + ' deep'],
        ])('T-12 formats 1 MB of %s quickly and within the limit', (_name, markdown) => {
            const started = performance.now();
            const result = format({ markdown, maxBodyLength: 1000 });
            expect(performance.now() - started).toBeLessThan(500);
            expect(textOf(result.html).length).toBeLessThanOrEqual(1000);
            expect(result.truncated).toBe(true);
        });
    });

    describe('empty input', () => {
        it.each(['', '   \n\t ', '<!-- c -->', 'a\u0000b'])('T-14 never throws on %j', (markdown) => {
            const result = format({ markdown });
            expect(result.html).not.toContain('\u0000');
            expect(result.truncated).toBe(false);
        });

        it('T-14 gives an empty body for empty input', () => {
            expect(['', '<p></p>']).toContain(format({ markdown: '' }).html);
        });
    });

    it('T-3 every stored body passes the imported profile unchanged', () => {
        expect(outputsForInvariant.length).toBeGreaterThan(10);
        for (const { html, args } of outputsForInvariant) expect(sanitizeAgain(html, args)).toBe(html);
    });

    describe('login normaliser', () => {
        it('T-15 keeps markup as text, strips control characters, caps the length and names an empty login', () => {
            expect(login('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>');
            expect(login('a\u0000b\u001Fc')).toBe('abc');
            expect(login('l'.repeat(300))).toHaveLength(255);
            expect(login('')).toBe('ghost');
            expect(login('\u0000\u0007')).toBe('ghost');
            expect(login('github-actions[bot]')).toBe('github-actions[bot]');
        });
    });

    describe('avatar normaliser', () => {
        it('T-16 keeps only allowlisted https avatars of github.com', () => {
            expect(avatar('https://avatars.githubusercontent.com/u/1?v=4')).toBe('https://avatars.githubusercontent.com/u/1?v=4');
            expect(avatar('https://secure.gravatar.com/avatar/x')).toBe('https://secure.gravatar.com/avatar/x');
            expect(avatar('http://www.gravatar.com/avatar/x')).toBe('https://www.gravatar.com/avatar/x');
            for (const url of [
                'javascript:alert(1)',
                'https://evil.example/a.png',
                '//evil.example/a.png',
                'data:image/png;base64,AAAA',
                'http://avatars.githubusercontent.com/u/1',
                `https://avatars.githubusercontent.com/${'a'.repeat(2049)}`,
                'not a url',
                'https://avatars.githubusercontent.com.evil.example/x',
                'https://user:pw@avatars.githubusercontent.com/x',
            ]) {
                expect(avatar(url), url).toBeNull();
            }
        });

        it('T-17 follows the configured provider host', () => {
            process.env.GITHUB_BASE_URL = 'https://ghe.corp.test';
            expect(avatar('https://avatars.githubusercontent.com/u/1', 'https://ghe.corp.test')).toBeNull();
            expect(avatar('https://ghe.corp.test/avatars/u/1', 'https://ghe.corp.test')).toBe('https://ghe.corp.test/avatars/u/1');
            expect(avatar('http://gitlab.local/uploads/-/avatar.png', 'http://gitlab.local')).toBe('http://gitlab.local/uploads/-/avatar.png');
        });
    });
});
