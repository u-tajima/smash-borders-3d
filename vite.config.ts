import { defineConfig } from 'vite';

export default defineConfig({
  base: process.env.GITHUB_ACTIONS ? '/smash-borders-3d/' : './',
  build: {
    target: 'es2022',
    outDir: 'dist',
  },
});
