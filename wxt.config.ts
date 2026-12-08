import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'Form2Cal',
    description:
      'Detect event-registration forms on Google Forms and Microsoft Forms and capture structured event details.',
    permissions: ['storage'],
  },
});
