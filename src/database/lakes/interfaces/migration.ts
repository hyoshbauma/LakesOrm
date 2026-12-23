
import type { QueryResult } from 'pg';

export interface MigrationContext {
  query: (sql: string, params?: unknown[]) => Promise<QueryResult>;
  log: (message: string) => void;
}

export interface Migration {
  name: string;
  timestamp: number;
  up: (ctx: MigrationContext) => Promise<void>;
  down: (ctx: MigrationContext) => Promise<void>;
}

export interface MigrationRecord {
  id: number;
  name: string;
  timestamp: number;
  executed_at: Date;
  checksum: string;
}

export interface MigrationResult {
  name: string;
  status: 'success' | 'failed' | 'skipped';
  duration: number;
  error?: string;
}

export interface MigrationPath { 
    path : string,
    referencesPath: string
    
}
