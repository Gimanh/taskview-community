import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.config';
import { SERIAL_SPECS } from './vitest.serial-specs';

const serial = mergeConfig(
    base,
    defineConfig({
        test: {
            include: SERIAL_SPECS,
            fileParallelism: false,
            env: { INTEGRATIONS_COMMENT_WORKERS: 'on' },
        },
    })
);

// arrays are concatenated by mergeConfig: the exclude of the base config would still hide these specs
serial.test = { ...serial.test, exclude: configDefaults.exclude };

export default serial;
