-- pgcrypto gives crypt() and gen_salt(): the bridges' client secrets are stored as bcrypt hashes.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
