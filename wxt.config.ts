import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  manifest: {
    key: 'odhjpgjankeegdojlgkbedlhlchpoffd',
    name: 'CalOnz — Instant Form-to-Calendar',
    short_name: 'CalOnz',
    description:
      'Automatically detect event registrations on Google Forms and Microsoft Forms and sync them to Google Calendar, Microsoft Outlook, or 1-click .ics files.',
    permissions: ['storage', 'identity'],
    host_permissions: [
      'https://oauth2.googleapis.com/*',
      'https://www.googleapis.com/*',
      'https://login.microsoftonline.com/*',
      'https://graph.microsoft.com/*',
    ],
  },
});
