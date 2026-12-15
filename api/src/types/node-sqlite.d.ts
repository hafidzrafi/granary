declare module 'node:sqlite' {
  export const Database: typeof DatabaseSync;
  export type Database = DatabaseSync;
  export const Statement: typeof StatementSync;
  export type Statement = StatementSync;
}
