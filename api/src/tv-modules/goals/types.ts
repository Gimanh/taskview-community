import { type } from 'arktype';
import type { GoalsSchemaTypeForSelect } from 'taskview-db-schemas';
import type { GoalPermissionsForClient } from '../../types/auth.types';
import { TaskArkTypeDay } from '../tasks/tasks.server.types';

const goalColorArkType = type(/^#[0-9a-fA-F]{6}$/).or('null');
const goalDeadlineArkType = TaskArkTypeDay.or('null');

export const GoalsArkTypeAdd = type({
    name: 'string',
    'description?': 'string | null',
    'color?': goalColorArkType,
    'deadline?': goalDeadlineArkType,
    'organizationId?': 'number',
});

export type GoalsArgAdd = typeof GoalsArkTypeAdd.infer;

export const GoalsArkTypeUpdate = type({
    id: 'number',
    'name?': 'string | null',
    'description?': 'string | null',
    'color?': goalColorArkType,
    "estimateUnit?": "'hours' | 'points'",
    'archive?': '0 | 1',
    'deadline?': goalDeadlineArkType,
});

export type GoalsArgUpdate = typeof GoalsArkTypeUpdate.infer;

export const GoalsArkTypeDelete = type({
    goalId: 'number',
});

export type GoalsArgDelete = typeof GoalsArkTypeDelete.infer;

export const GoalsArkTypeFetch = type({
    'organizationId?': type('string | number').pipe((v) => Number(v)),
});

export type GoalsArgFetch = typeof GoalsArkTypeFetch.infer;

export type GoalsItemForClientWithPermissions = GoalsSchemaTypeForSelect & { permissions: GoalPermissionsForClient };

export type GoalsArgCreateInbox = {
    ownerId: number;
    organizationId: number;
};

export type GoalsArgFetchOwnIds = {
    userId: number;
    organizationId?: number;
    includeArchived?: boolean;
};

export type GoalsArgFetchAccessibleIds = {
    organizationId?: number;
    includeArchivedOwn?: boolean;
};
