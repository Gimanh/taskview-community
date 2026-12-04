import { configDefaults, defineWorkspace } from 'vitest/config';

// Spec files that must not run next to each other: each starts the whole app with its own connection pool and
// then loads it heavily, so several of them at once exhaust the connections of the test database.
// They run one after another in a single worker; everything else keeps running in parallel.
// (fileParallelism is ignored per project in vitest 2, a single fork is what makes the files queue up.)
const SERIAL_SPECS = ['src/tv-modules/tasks/__tests__/TaskBulk*.integration.spec.ts'];

export default defineWorkspace([
    {
        extends: './vitest.config.ts',
        test: { name: 'parallel', exclude: [...configDefaults.exclude, ...SERIAL_SPECS] },
    },
    {
        extends: './vitest.config.ts',
        test: { name: 'serial', include: SERIAL_SPECS, poolOptions: { forks: { singleFork: true } } },
    },
]);
