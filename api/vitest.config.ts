import {defineConfig} from 'vitest/config';

// Unit tests: pure functions only, no database, Redis or network.
export default defineConfig({
    test: {
        include: ['test/unit/**/*.test.ts'],
        environment: 'node',
    },
});
