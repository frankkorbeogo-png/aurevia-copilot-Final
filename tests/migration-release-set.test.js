import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir,readFile} from 'node:fs/promises';

const migrationDir=new URL('../supabase/migrations/',import.meta.url);
const names=(await readdir(migrationDir)).filter(x=>x.endsWith('.sql')).sort();
const versions=names.map(x=>x.slice(0,14));
const applied=['20261117141437','20261117141448','20261117141451','20261117141454','20261117141457','20261117141503','20261117141507','20261117141509','20261117141512','20261117141515','20261117141520','20261117141523','20261117141525','20261117141527','20261117141530','20261117141536','20261117141538','20261117141541','20261117141544','20261117141549'];

test('le dossier de production contient 85 fichiers de migration uniques, dont 84 déjà enregistrés',()=>{
 assert.equal(names.length,85);
 assert.equal(new Set(versions).size,85);
 assert.ok(names.some(x=>x.startsWith('20261216190000_aurevia_single_use_server_attested_scenario_proofs')));
 assert.ok(names.some(x=>x.startsWith('20261110073307_create_aurevia_core_tables')));
 assert.ok(names.some(x=>x.startsWith('20261116160908_aurevia_manual_journal_cloud_sync')));
 assert.ok(names.some(x=>x.startsWith('20261117074953_aurevia_privacy_policy_acceptances')));
 for(const version of applied)assert.ok(names.some(x=>x.startsWith(version+'_')),'migration appliquée absente: '+version);
});

test('aucun snapshot de staging ni ancienne politique DELETE Telegram directe ne peut être poussé en production',()=>{
 assert.ok(names.every(x=>!/staging|allow_users_to_unlink_own_telegram/i.test(x)));
});

test('les snapshots de staging et les migrations retirées sont archivés hors du dossier de production',async()=>{
 const staging=await readdir(new URL('../supabase/staging-bootstrap/',import.meta.url));
 const retired=await readdir(new URL('../supabase/retired-migrations/',import.meta.url));
 assert.ok(staging.includes('README.md'));
 assert.ok(staging.some(x=>x.includes('staging_schema_snapshot_tables')));
 assert.ok(retired.includes('20261112190000_allow_users_to_unlink_own_telegram.sql'));
 const plan=await readFile(new URL('../supabase/RELEASE-MIGRATION-PLAN-2.4.19.md',import.meta.url),'utf8');
 assert.match(plan,/84 migrations appliquées/);
 assert.match(plan,/aucune migration n'est en attente/);
});

test('la RPC avancée de création protège le prix réel, les ordres conditionnels et la devise',async()=>{
 const sql=await readFile(new URL('../supabase/migrations/20261117141549_aurevia_restore_advanced_trade_rpc_after_currency_guard_regression.sql',import.meta.url),'utf8');
 assert.match(sql,/ACTUAL_FILL_PRICE_REQUIRED/);
 assert.match(sql,/PENDING_ORDER_ACTUAL_FILL_NOT_ALLOWED/);
 assert.match(sql,/STOP_LIMIT_REQUIRES_TRIGGER_AND_LIMIT/);
 assert.match(sql,/STOP_LIMIT_PRICE_ORDER_INVALID/);
 assert.match(sql,/PROFILE_ACCOUNT_CURRENCY_MISMATCH/);
 assert.match(sql,/REVOKE ALL ON FUNCTION public\.aurevia_create_position_from_scenario\(uuid,uuid,text,numeric,jsonb,jsonb\)/);
 assert.match(sql,/GRANT EXECUTE ON FUNCTION public\.aurevia_create_position_from_scenario\(uuid,uuid,text,numeric,jsonb,jsonb,boolean\) TO service_role/);
});
