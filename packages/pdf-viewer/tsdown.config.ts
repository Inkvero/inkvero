import { defineConfig, type UserConfig } from 'tsdown';

// One ES module entry. Runtime dependencies and the React peers stay external (imported by the host's bundler);
// the private @inkvero/core workspace is a dev dependency, so its code is compiled into this package. Declarations
// are emitted with Oxc from the public API files (which carry explicit types) and bundled into one index.d.ts.
const config: UserConfig = defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'browser',
  target: 'es2022',
  dts: { generator: 'oxc' },
  sourcemap: false,
  clean: true,
});

export default config;
