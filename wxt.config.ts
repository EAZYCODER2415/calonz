import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  manifest: {
    key: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAstCqb2+mSF5wzaSX9kTIGA399tN7evpt8mWgw1M+aElc2bEEsx9lOtkIuZ5KCqe0oKZ2ozD2KN1hlxRYQqNCEyh0lt+7ZoMqiONVGyYMbdv6nqZUxcKx/rcJ99+6n7N60mZjbnXYkazst+XKQ/Z2pRB4VYmdNFowHM5cN1Qisga+LILCGz26X+olUKKt3wTZFspUS8HmQWXarR5d2+DhV7tGBKDpZfD+gdvRgY8Bp/MbM9LU0D5wc/vjSynRH15UjcQxJ3gT44z4uaaJjEzVPnB1pz1hTdq9Nwp3gTYfyfw1XpqRB3FT9UWNg+195VKmPY249fxi1R1ZZybp0ndr6QIDAQAB',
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
