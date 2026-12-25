import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'src/ui/icons.tsx'] },
  ...tseslint.configs.recommended,
  {
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      'no-console': 'error',
      // One API layer: nothing else may talk to the network.
      'no-restricted-globals': ['error', { name: 'fetch', message: 'Go through src/api/http.ts' }],
      'no-restricted-syntax': [
        'error',
        { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: 'Never render raw HTML.' },
      ],
    },
  },
  { files: ['src/api/http.ts', 'tests/**'], rules: { 'no-restricted-globals': 'off' } },
  { files: ['e2e/**'], rules: { 'no-console': 'off' } },
);
