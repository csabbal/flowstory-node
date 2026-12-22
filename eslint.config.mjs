import { defineConfig } from 'eslint/config'
import tseslint from 'typescript-eslint'

export default defineConfig([
    { ignores: ['**/*.js', '**/*.mjs', '**/*.cjs', 'dist/**'] },
    tseslint.configs.recommended,
    {
        files: ['**/*.ts'],
        rules: {
            '@typescript-eslint/no-explicit-any': 'off',
            '@typescript-eslint/no-empty-function': 'off',
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '_', varsIgnorePattern: '_' }],
            '@typescript-eslint/array-type': 'error',
            'semi': ['error', 'never'],
            'max-len': ['error', { code: 120 }]
        }
    },
    { files: ['**/*.spec.ts'], rules: { '@typescript-eslint/no-unused-expressions': 'off' } }
])
