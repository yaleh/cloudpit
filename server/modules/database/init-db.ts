import { getConnection } from "@/modules/database/core/index.js";
import { COMMAND_RECEIPTS_SCHEMA_SQL } from "@/modules/database/repositories/observation/command-receipts.schema.js";
import { runMigrations } from "@/modules/database/migrations.js";
import { INIT_SCHEMA_SQL } from "@/modules/database/schema.js";

// Initialize database with schema
export const initializeDatabase = async () => {
    try {
        const db = getConnection();
        db.exec(INIT_SCHEMA_SQL);
        // The durable command-receipt tables are shipped in their own schema module so the
        // line-budget grandfather on schema.ts only shrinks; applying them here is still the
        // one initialization path every fresh database takes.
        db.exec(COMMAND_RECEIPTS_SCHEMA_SQL);
        console.log('Database schema applied');
        runMigrations(db);
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.log('Database initialization failed', { error: message });
        throw err;
    }
};
