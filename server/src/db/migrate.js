import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from '../config/db.js';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');

pool.query(schema)
  .then(() => {
    console.log('Schema applied successfully.');
    return pool.end();
  })
  .catch((err) => {
    console.error('Failed to apply schema:', err);
    process.exit(1);
  });
