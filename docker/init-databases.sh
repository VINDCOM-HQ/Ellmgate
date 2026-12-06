#!/bin/bash
set -e

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
    DO \$\$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'admin_console') THEN
        CREATE ROLE admin_console LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
      END IF;
    END \$\$;
    ALTER ROLE admin_console LOGIN PASSWORD '${POSTGRES_ADMIN_CONSOLE_PASSWORD:-$POSTGRES_PASSWORD}';
    SELECT 'CREATE DATABASE admin_console OWNER admin_console'
      WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'admin_console')\gexec

    DO \$\$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gateway') THEN
        CREATE ROLE gateway LOGIN
          NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
      END IF;
    END \$\$;
    ALTER ROLE gateway LOGIN PASSWORD '${GATEWAY_DB_PASSWORD:-$POSTGRES_PASSWORD}';
    SELECT 'CREATE DATABASE ellmgate_gateway OWNER gateway'
      WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'ellmgate_gateway')\gexec

    \c admin_console
    CREATE EXTENSION IF NOT EXISTS vector;
EOSQL
