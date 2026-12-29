import type { CommentPublicNameArgs } from './types';

// How a TaskView user is named on a git provider: the login, never anything that looks like an e-mail
export class CommentPublicName {
    static readonly FALLBACK = 'A TaskView user';
    private static readonly MAX_LENGTH = 64;

    static of(args: CommentPublicNameArgs): string {
        const login = CommentPublicName.withoutControlCharacters(args.login ?? '').trim();
        if (login === '' || login.includes('@')) return CommentPublicName.FALLBACK;
        return login.slice(0, CommentPublicName.MAX_LENGTH);
    }

    static withoutControlCharacters(text: string): string {
        let result = '';
        for (const char of text) {
            const code = char.charCodeAt(0);
            if (code > 0x1f && code !== 0x7f) result += char;
        }
        return result;
    }
}
