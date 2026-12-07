# Migraciones repetibles

El deploy (`.github/workflows/deploy.yml`) corre **todas** estas, en orden, antes de arrancar la versión nueva.
Por eso cada una tiene que poder correrse muchas veces sin cambiar nada la segunda vez
(`ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`…) y nunca borrar datos.

Las que no son repetibles (el esquema inicial, cargas de datos) van en `db/migrations/` y se corren a mano.
