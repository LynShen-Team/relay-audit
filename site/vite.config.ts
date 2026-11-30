import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Served from https://lynshen-team.github.io/relay-audit/. The design kit lives in public/assets and is
// loaded untouched, so Vite's own output goes to "bundle".
export default defineConfig({ base: './', plugins: [react()], build: { assetsDir: 'bundle' } });
