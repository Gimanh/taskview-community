import type { RepoFullNameCheckArgs } from './types';

const REPO_PATH_SEGMENT = /^[A-Za-z0-9_.-]+$/;

function isRepoPathSegment(segment: string): boolean {
    return REPO_PATH_SEGMENT.test(segment) && segment !== '.' && segment !== '..';
}

export function isValidRepoFullName(args: RepoFullNameCheckArgs): boolean {
    const segments = args.repoFullName.split('/');
    const depthAllowed = args.provider === 'gitlab' ? segments.length >= 2 : segments.length === 2;
    return depthAllowed && segments.every(isRepoPathSegment);
}

export function repoApiPath(repoFullName: string): string {
    const segments = repoFullName.split('/');
    if (segments.length !== 2 || !segments.every(isRepoPathSegment)) {
        throw new Error('Repository name is not in the owner/repository form');
    }
    return segments.map(encodeURIComponent).join('/');
}
