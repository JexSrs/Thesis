import {defineConfig} from 'vitest/config';

// End-to-end tests: run against a running API (see test/e2e.sh), which plays the part of a bridge.
export default defineConfig({
    test: {
        include: ['test/e2e/**/*.e2e.test.ts'],
        environment: 'node',
        testTimeout: 30_000,
        hookTimeout: 30_000,
        fileParallelism: false,
    },
});
