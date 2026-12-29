import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { configDefaults, defineConfig } from 'vitest/config';
import { SERIAL_SPECS } from './vitest.serial-specs';

const privateEnvPath = path.join(__dirname, 'conf.private.json');
const privateEnv: Record<string, string> = existsSync(privateEnvPath) ? JSON.parse(readFileSync(privateEnvPath, 'utf-8')) : {};

export default defineConfig({
    test: {
        // these run one at a time through vitest.serial.config.ts (pnpm test:serial), see vitest.serial-specs.ts
        exclude: [...configDefaults.exclude, ...SERIAL_SPECS],
        testTimeout: 5000,
        // PostgreSQL of dev-containers-test/docker-compose.test-db.yml, started and migrated on demand
        globalSetup: [path.join(__dirname, 'vitest.global-setup.ts')],
        env: {
            NODE_ENV: 'development',
            DB_HOST: 'localhost',
            DB_USER: 'tvdbuser',
            DB_PASSWORD: 'tvdbpass-api-tests',
            DB_NAME: 'taskviewdb',
            DB_PORT: '15433',
            APP_PORT: '1401',
            JWT_SIGN: '29873kjLIJ*&(*uklkjh#$&*&)',
            ACCESS_LIFE_TIME: '5d',
            REFRESH_LIFE_TIME: '3s',
            JWT_ALG: 'HS256',
            ENCRYPTION_KEY: 'ab'.repeat(32),
            // every spec file starts the app and they share users and the address: the limits would count them
            // all together. The rate limit specs build their own limiter.
            RATE_LIMIT_MODE: 'off',
            // every spec process runs the job queue on the same database: one would take another's comment jobs
            // without the nock setup they need. The serial config turns the workers back on
            INTEGRATIONS_COMMENT_WORKERS: 'off',
            FILE_STORAGE_PROVIDER: 'local',
            FILE_STORAGE_LOCAL_DIR: './.test-data/files',
            FILE_MAX_SIZE_MB: '1',
            // SeaweedFS from dev-containers-test/docker-compose.seaweedfs.yml
            FILE_STORAGE_S3_BUCKET: 'taskview-test',
            FILE_STORAGE_S3_REGION: 'us-east-1',
            FILE_STORAGE_S3_ENDPOINT: 'http://localhost:8333',
            FILE_STORAGE_S3_ACCESS_KEY: 'taskview',
            FILE_STORAGE_S3_SECRET_KEY: 'taskview-secret',
            FILE_STORAGE_S3_FORCE_PATH_STYLE: 'true',
            ...privateEnv,
            APP_URL: 'http://localhost:3000',
        },
    },
});
