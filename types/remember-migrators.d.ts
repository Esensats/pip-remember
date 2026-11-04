/**
 * Types for `@seangle/remember-migrators` 0.1.1. The package ships JavaScript only; this declares the part
 * `pip-remember` uses. Mirrors `packages/migrators/src/types.ts` and `index.ts`.
 */
declare module "@seangle/remember-migrators" {
    export interface MigrationDetection {
        migrator: string;
        description: string;
        source: string;
        target: string;
        sourceVersion: number;
    }

    export interface MigrationPlan {
        migrator: string;
        source: string;
        target: string;
        inPlace: boolean;
        facts: number;
        memoryText: string;
        notes: unknown[];
        skipped: unknown[];
        warnings: string[];
    }

    export interface MigrationReport {
        ok: true;
        migrator: string;
        source: string;
        target: string;
        dryRun: boolean;
        facts: number;
        notes: number;
        skipped: unknown[];
        warnings: string[];
        wrote: string[];
    }

    export function defaultLocations(workspace: string): { source: string; target: string };
    export function detectMigrations(
        source: string,
        target: string,
    ): Promise<MigrationDetection[]>;
    export function migrate(options: {
        source: string;
        target: string;
        migrator?: string;
        dryRun?: boolean;
    }): Promise<MigrationReport & { plan: MigrationPlan }>;
}
