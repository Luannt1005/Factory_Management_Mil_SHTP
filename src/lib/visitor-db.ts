import { Pool } from 'pg';
import { readEnv, readPort } from './env';

// Everything from .env.local: VISITOR_DB_* when the visitor database lives elsewhere, otherwise the shared DB_* server
const dbServer = readEnv(['VISITOR_DB_SERVER', 'DB_SERVER'], 'Visitor DB');
const dbPort = readPort(['VISITOR_DB_PORT', 'DB_PORT'], 5432);
const dbUser = readEnv(['VISITOR_DB_USER', 'DB_USER'], 'Visitor DB');
const dbPassword = readEnv(['VISITOR_DB_PASSWORD', 'DB_PASSWORD'], 'Visitor DB');
// Database of the external visitor project
const dbName = process.env.VISITOR_DB_NAME || 'Visitor_database';

console.log(`[Visitor DB Config] Server: ${dbServer}, Port: ${dbPort}, User: ${dbUser ? '***' : 'missing'}, DB: ${dbName}`);

const pool = new Pool({
    user: dbUser,
    password: dbPassword,
    host: dbServer,
    port: dbPort,
    database: dbName,
    ssl: false,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 2000,
});

export async function getVisitorDbConnection() {
    try {
        const client = await pool.connect();
        client.release();
        return pool;
    } catch (err: any) {
        console.error('Visitor Database connection failed:', err.message);
        throw err;
    }
}
