import { TaskFieldPermissionsForWatching } from './tasks.server.types';
import type { HideTaskFieldsArgs, HideUnwatchableTaskFieldsArgs, TaskWatchableField } from './tasks.server.types';

export function unwatchableTaskFields(checker: HideUnwatchableTaskFieldsArgs<object>['checker']): TaskWatchableField[] {
    return (Object.keys(TaskFieldPermissionsForWatching) as TaskWatchableField[]).filter(
        (key) => !checker.hasPermissions(TaskFieldPermissionsForWatching[key])
    );
}

/** Nulls the given task fields; mutates and returns the task. */
export function hideTaskFields<T extends object>(args: HideTaskFieldsArgs<T>): T {
    const task = args.task as Record<TaskWatchableField, unknown>;
    args.fields.forEach((key) => {
        task[key] = null;
    });
    return args.task;
}

/** Nulls every task field the checker does not allow to watch; mutates and returns the task. */
export function hideUnwatchableTaskFields<T extends object>(args: HideUnwatchableTaskFieldsArgs<T>): T {
    return hideTaskFields({ task: args.task, fields: unwatchableTaskFields(args.checker) });
}
