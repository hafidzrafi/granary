# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Initial `granary` monorepo workspace (`shared`, `api`, `web`) targeting Node.js `>=26.0.0`.
- TypeScript `6.0.3` project references configuration with `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `isolatedModules`, and `erasableSyntaxOnly`.
- ESLint `10.17.0` flat configuration with `typescript-eslint` strict type-checked rules and Vitest `5.1.2` test runner.
- GitHub Actions CI workflow running typecheck, lint, test, and build gates.
