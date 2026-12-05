import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/', 'plans/', 'docs/design/'] },
  js.configs.recommended,
  {
    rules: {
      // `_name` marks a value pulled out only to leave it behind ({ secret: _s, ...rest }).
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_', caughtErrors: 'none' }],
      // An empty catch is how this code says "best effort": a tab that closed, a server that stopped.
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    files: ['extension/**/*.js'],
    languageOptions: { globals: { ...globals.browser, ...globals.webextensions } },
  },
  {
    // The content scripts are classic scripts, not modules.
    files: ['extension/overlay/*.js', 'extension/lib/done.js'],
    languageOptions: { sourceType: 'script' },
  },
  {
    files: ['lib/**/*.mjs', 'scripts/**/*.mjs', 'test/**/*.mjs', 'eslint.config.js'],
    languageOptions: { globals: globals.node },
  },
  {
    // These tests also hand functions to Playwright, which runs them in the browser.
    files: ['test/extension.test.mjs', 'test/welcome.test.mjs', 'marketing/**/*.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser, ...globals.webextensions } },
  },
];
