import js from '@eslint/js';
import pluginQuery from '@tanstack/eslint-plugin-query';
import pluginRouter from '@tanstack/eslint-plugin-router';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'coverage', 'src/routeTree.gen.ts', 'src/api/schema.d.ts', 'public/theme-init.js'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommended,
      ...pluginQuery.configs['flat/recommended'],
      ...pluginRouter.configs['flat/recommended'],
      reactHooks.configs.flat['recommended-latest'],
      jsxA11y.flatConfigs.recommended,
    ],
    languageOptions: {
      ecmaVersion: 2023,
      globals: globals.browser,
    },
    plugins: { 'react-refresh': reactRefresh },
    rules: {
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      // Dialogs and the login form focus their first field on purpose.
      'jsx-a11y/no-autofocus': 'off',
      // Tooltip triggers on plain text (span, time) and the focusable picture (role=group) take focus so
      // keyboard users can read the tooltip or move the camera.
      'jsx-a11y/no-noninteractive-tabindex': [
        'error',
        { tags: ['span', 'time'], roles: ['group'], allowExpressionValues: true },
      ],
      'jsx-a11y/label-has-associated-control': [
        'error',
        { controlComponents: ['Switch', 'Checkbox'], depth: 3 },
      ],
    },
  },
  {
    // shadcn components, as generated (e.g. InputGroup focuses its input when the frame is clicked).
    files: ['src/components/ui/**/*.tsx'],
    rules: {
      'jsx-a11y/click-events-have-key-events': 'off',
      'jsx-a11y/no-noninteractive-element-interactions': 'off',
    },
  },
  {
    // shadcn components export variants and helpers next to components, as generated.
    files: [
      'src/components/ui/**/*.tsx',
      'src/routes/**/*.tsx',
      'src/test/**/*.{ts,tsx}',
      '**/*.test.{ts,tsx}',
    ],
    rules: { 'react-refresh/only-export-components': 'off' },
  },
  {
    files: ['vite.config.ts'],
    languageOptions: { globals: globals.node },
  },
);
