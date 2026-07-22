// Carga variables de entorno desde .env (formato KEY=VALUE, un par por línea).
// Sin dependencias externas. Las variables ya presentes en el entorno del proceso
// (p. ej. seteadas por el shell o por el orquestador de despliegue) tienen prioridad.
// Debe ser el PRIMER import de server/index.js: los módulos que leen process.env
// a nivel de módulo (billing.js, db.js) necesitan estos valores ya seteados.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = process.env.LEGALAR_ENV_FILE || path.join(__dirname, "..", ".env");

try {
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m) continue; // ignora comentarios (#...) y líneas vacías
      let value = m[2];
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (process.env[m[1]] === undefined) process.env[m[1]] = value;
    }
  }
} catch (err) {
  process.stderr.write(`[env] no se pudo leer ${envPath}: ${err.message}\n`);
}
