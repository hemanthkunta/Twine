import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
    plugins: [react(), tailwindcss()],
    build: {
        rollupOptions: { output: { manualChunks(id) {
            if (id.includes('/node_modules/libsignal-protocol-typescript/') ||
                id.includes('/node_modules/curve25519') || id.includes('/node_modules/@privacyresearch/')) return 'signal';
            if (id.includes('/node_modules/lucide-react/')) return 'icons';
            if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react';
            if (/node_modules\/(@noble|@privacyresearch|protobufjs|long)\//.test(id)) return 'encryption';
        } } },
    },
    server: {
        port: 3000,
        proxy: {
            '/api': {
                target: process.env.VITE_PROXY_TARGET || 'http://localhost:4000',
                changeOrigin: true,
            },
            '/uploads': {
                target: process.env.VITE_PROXY_TARGET || 'http://localhost:4000',
                changeOrigin: true,
            },
            '/ws': {
                target: (process.env.VITE_PROXY_TARGET || 'http://localhost:4000').replace(/^http/, 'ws'),
                ws: true,
                changeOrigin: true,
            },
        },
    },
});
