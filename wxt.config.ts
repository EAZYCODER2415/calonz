import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'Form2Cal',
    description:
      'Automatically add workshops, hackathons, and campus events from Google Forms and Microsoft Forms to your calendar.',
    permissions: ['storage', 'identity'],
    host_permissions: [
      'https://oauth2.googleapis.com/*',
      'https://www.googleapis.com/*',
      'https://login.microsoftonline.com/*',
      'https://graph.microsoft.com/*',
    ],
  },
});
