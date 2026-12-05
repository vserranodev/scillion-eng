import { defineConfig } from '@hey-api/openapi-ts';

export default defineConfig({
  input: {
    path: 'http://127.0.0.1:8000/openapi.json'
  },
  output: {
    path: 'src/lib/api',
    clean: true,
    indexFile: true,
  },
  plugins: [
    { name: '@hey-api/typescript' },
    { name: '@hey-api/client-fetch' },
    { 
      name: '@hey-api/sdk',
    }
  ],
});