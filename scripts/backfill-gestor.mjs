#!/usr/bin/env node
/**
 * Backfill: atribuye reservas viejas a un gestor para poder liquidarle su parte.
 *
 * Contexto: por el bug del middleware (ya corregido), las reservas hechas con el
 * enlace de un gestor se guardaban con managerId NULL y comisión 0: la venta
 * existía pero no quedaba a nombre del gestor y el panel decía que no tenía
 * comisiones pendientes de pago.
 *
 * Este script, SOLO LECTURA por defecto:
 *   1. Lista las reservas candidatas (por rango de fechas o códigos).
 *   2. Calcula la comisión como total * tasa% del gestor (tasa PERCENT).
 *      Si la tasa es FIXED, la comisión no se puede deducir del total: el
 *      script lo avisa y esas reservas hay que ajustarlas a mano.
 *   3. Con --apply ejecuta los UPDATE; sin él, solo muestra qué haría.
 *
 * Uso (necesita D1_PROXY_URL y D1_PROXY_TOKEN en el entorno, los mismos de
 * producción; en local puedes tomarlos de Render > Environment):
 *
 *   node scripts/backfill-gestor.mjs --code ERNES1234 --from 2026-11-01 --to 2026-12-07
 *   node scripts/backfill-gestor.mjs --code ERNES1234 --codes MOOD-ABC12,MOOD-XYZ99 --apply
 *
 * Requisitos: --code (código del gestor) y al menos --from/--to o --codes.
 * --apply es lo único que escribe; sin ese flag todo es simulación.
 */
import { readFileSync } from "node:fs";

function loadEnvFile(file) {
  try {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m || line.trim().startsWith("#")) continue;
      if (process.env[m[1]] !== undefined) continue;
      let value = m[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      process.env[m[1]] = value;
    }
  } catch {
    /* sin .env: se usan las variables del entorno */
  }
}
loadEnvFile(".env.local");
loadEnvFile(".env");

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : null;
};
const has = (name) => args.includes(`--${name}`);

const code = flag("code");
const from = flag("from");
const to = flag("to");
const codesArg = flag("codes");
const apply = has("apply");

if (!code || (!codesArg && !from && !to)) {
  console.error(
    "Uso: node scripts/backfill-gestor.mjs --code ERNES1234 [--from 2026-11-01] [--to 2026-12-07] [--codes MOOD-A1,MOOD-B2] [--apply]",
  );
  process.exit(1);
}

const PROXY_URL = process.env.D1_PROXY_URL?.trim();
const TOKEN = process.env.D1_PROXY_TOKEN?.trim();
if (!PROXY_URL || !TOKEN) {
  console.error("Faltan D1_PROXY_URL y D1_PROXY_TOKEN en el entorno.");
  process.exit(1);
}

async function query(sql, params = []) {
  const res = await fetch(PROXY_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-d1-proxy-token": TOKEN },
    body: JSON.stringify({ sql, params, mode: "raw" }),
    signal: AbortSignal.timeout(30_000),
  });
  const data = await res.json().catch(() => null);
  if (!data || data.ok === false) {
    throw new Error(`Consulta falló: ${data?.error ?? res.status}`);
  }
  const [columns, ...rows] = data.columns ? [data.columns, ...data.rows] : [];
  return rows.map((row) => Object.fromEntries(columns.map((c, i) => [c, row[i]])));
}

async function run(sql, params = []) {
  const res = await fetch(PROXY_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-d1-proxy-token": TOKEN },
    body: JSON.stringify({ sql, params, mode: "run" }),
    signal: AbortSignal.timeout(30_000),
  });
  const data = await res.json().catch(() => null);
  if (!data || data.ok === false) {
    throw new Error(`UPDATE falló: ${data?.error ?? res.status}`);
  }
  return data;
}

// 1. El gestor y su tasa.
const [manager] = await query(
  `SELECT id, email, name, managerRateType, managerRateValue, managerActive
   FROM "User" WHERE managerCode = ? AND role = 'GESTOR' LIMIT 1`,
  [code],
);
if (!manager) {
  console.error(`No hay gestor con código ${code}.`);
  process.exit(1);
}
const rate = Number(manager.managerRateValue ?? 0);
console.log(
  `Gestor: ${manager.name || manager.email} (${manager.id}) · tasa ${manager.managerRateType} ${rate}${manager.managerRateType === "PERCENT" ? "%" : ""}`,
);
if (manager.managerRateType !== "PERCENT") {
  console.error(
    "La tasa del gestor es FIXED: la comisión no se puede deducir del total del pedido.",
  );
  console.error(
    "Pasá la tasa a PERCENT (temporalmente, desde el panel) o ajustá las comisiones a mano.",
  );
  process.exit(1);
}

// 2. Candidatas: sin gestor asignado y sin liquidar.
const conditions = [`r."managerId" IS NULL`, `r."payoutId" IS NULL`, `r.status != 'CANCELLED'`];
const params = [];
if (codesArg) {
  const list = codesArg.split(",").map((c) => c.trim().toUpperCase()).filter(Boolean);
  conditions.push(`UPPER(r.code) IN (${list.map(() => "?").join(",")})`);
  params.push(...list);
} else {
  if (from) {
    conditions.push(`r."createdAt" >= ?`);
    params.push(`${from}T00:00:00.000Z`);
  }
  if (to) {
    conditions.push(`r."createdAt" <= ?`);
    params.push(`${to}T23:59:59.999Z`);
  }
}
const candidates = await query(
  `SELECT r.id, r.code, r."createdAt", r.total, r.currency, r."customerNote",
          u.email AS "customerEmail", u.name AS "customerName"
   FROM "Reservation" r LEFT JOIN "User" u ON u.id = r."userId"
   WHERE ${conditions.join(" AND ")} ORDER BY r."createdAt" ASC`,
  params,
);

if (candidates.length === 0) {
  console.log("No hay reservas candidatas con esos filtros.");
  process.exit(0);
}

console.log(`\n${candidates.length} reserva(s) candidata(s):`);
let totalCommission = 0;
for (const r of candidates) {
  const commission = Math.round(Number(r.total) * (rate / 100) * 100) / 100;
  totalCommission += commission;
  const cliente = r.customerName || r.customerEmail || "(sin nombre)";
  console.log(
    `  ${r.code} · ${r.createdAt?.slice(0, 10)} · total ${r.total} ${r.currency} · comisión ${commission.toFixed(2)} · ${cliente} · nota: ${r.customerNote ?? "-"}`,
  );
}
console.log(`\nComisión total a asignar: ${totalCommission.toFixed(2)}`);

if (!apply) {
  console.log("\nSIMULACIÓN (no se escribió nada). Repasá la lista y si es correcta, agregá --apply.");
  process.exit(0);
}

// 3. Aplica los UPDATE, una reserva por consulta (más fácil de auditar).
let updated = 0;
for (const r of candidates) {
  const commission = Math.round(Number(r.total) * (rate / 100) * 100) / 100;
  await run(
    `UPDATE "Reservation" SET "managerId" = ?, "managerRateType" = ?, "managerRateValue" = ?, "managerSurcharge" = ?, "managerCommission" = ? WHERE id = ? AND "managerId" IS NULL`,
    [manager.id, "PERCENT", rate, commission, commission, r.id],
  );
  updated += 1;
  console.log(`  ✓ ${r.code} atribuida a ${manager.name || manager.email} (comisión ${commission.toFixed(2)})`);
}
console.log(`\nListo: ${updated} reserva(s) atribuidas. Ya podés liquidar desde el panel.`);
