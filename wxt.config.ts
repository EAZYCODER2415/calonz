import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  manifest: {
    key: 'MIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCy0Kpvb6ZIXnDNpJf2RMgYDf3203t6+m3yZaDDUz5oSVzZsQSzH2U62Qi5nkoKp7SgpnajMPYo3WGXFFhCo0ITKHSW37tmgyqI41UbJgxt2/qeplTFwrH+twn337qfs3rSZmNuddiRrOy35cpD9nalEHhViZ00WjAczlw3VCKyBr4sgsIbPbpf6iVQoq3fBNkWylRLweZBZdqtHl3b4OFXu0YEoOll8P6B29GBjwGn8xsz0tTQPnBz++NLKdEfXlSNxDEneBPjjPi5pomMTNU+cHWnPWFN2r03CneBNh/J/DVempEHcVP1RY2D7X3lUqY9jbj1/GLVHVlnJunSd2vpAgMBAAECggEAD0WifaPMncfj6X31W2hF3XjgdM+PvCtqu+k+VEBZVA3XLmG5U+6wz77DYufbTTkQ98GP4C5pb7vZcgGGUj0TgrbE6/5BL3QXbDT1fiNlrCi9qTjtt5NooVqsffoJPEq91cqlEyuUd68MHquAQ9K0EMzGm905F6rcpH38qUSraLnliW+4aZmd3nSW5Y3Up+CATVSp0/iV3BD/H5RYJ9UC6m730kWQ/+3MkiwRgflv9NdC6mYMcSS0UbR/DTteLApsK12oEuQOi5Oi7mx2WsWVzXNQ49b1ivWyM4xiQhRhjqdHz1VCkUD6Up3JKs0/Ug0eVVBj7WWMFT9zsdWeo58oAwKBgQDc/tTRzWVgUph3ZHMfhEjNjBXsZQM5z5ZJV2YyR6cWCLPOCACsm7/vOcuZqA2csQ0JDaG3MLF5OylViLMTKKQj4pv8O9bGsoKWKU+I8ml3WPCIQ9lalPU2SOoai+mDSDIdx0/Jfs8GLnzZz5j5YOlfXFkb0GrK20ACORqZA3tJmwKBgQDPI3WW20m5cz1kl29hdGiID+ZPiA07x6aY+n2ZQqk82zPgTOl8SlTIy0GYlah5hPR4fsaP2aEM3SzgN2R4XvhFq9ZcF2hSUSvSjj7TvcoTZRpuk77Zq8ztYdJdM8hO5A6Jy0OAtK9nXcJeRP5XGLbPUHVE+OYymgbvkJh1I7wKywKBgDx7QaNpoyUJddC3HQqzGXmnrRhVTNy1g1vvH3kDQyc0moD4j7atqYm/N4mGBLOtgPPJV0jberbDCjzufJPxu3pWunn9pnoawMJ369x++34+SRYB+6peuf1xVyCMyguz5oNf2OY8XkxCzMiPmD4n17bRf1GtaIy8FHiHSFA4M7WhAoGAUe+w4A+2Rglzy4qroF0vzEKd0+/5bCA5omHTtQBNeaksCBnkcinlB9h/BiCNGCSjn9ZmLRjlP/VtfvPqZkMK6mRi0uLffVBmiU+DQrbcbHed0QfYgroWwf/j+sI1Bh/oMFGbThorGDRaYnfgNAuupKsq+DGMvY94FuOXqx6Lj6kCgYAg0ndnOMeMolUPMz8gQgSbMyUYqTQE4j/53ldp3k58lLP/2GUzn3gHRVf9EELM7Gwjyb85gGHXdE/TDr2U4cg4uKowkMU2qpR8nj6YOrnMEoX4P2SQxqnWtcX5Nx5wv+5y+8ZxQxHBAQzh6mnZ6k0IdZ9nFeDHPpofsepfVMG+xw==',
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
