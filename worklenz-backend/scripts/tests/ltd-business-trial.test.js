// Run with pg_virtualenv node --test scripts/tests/ltd-business-trial.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Pool } = require("pg");
const migration = require("../../database/pg-migrations/1795980000000_add_ltd_business_trial");

test("Business trial eligibility and concurrent promotional claims", async () => {
  const schema = "trial_" + randomUUID().replaceAll("-", "");
  const pool = new Pool({ options: `-c search_path=${schema}` });
  const owner = randomUUID();
  const org = randomUUID();
  const tier = randomUUID();
  const params = [owner, org];
  const eligible = async () => (await pool.query("SELECT can_start_trial FROM business_trial_offer($1,$2)", params)).rows[0].can_start_trial;
  const start = () => pool.query("SELECT * FROM start_business_trial_offer($1,$2)", params);
  const pgm = { sql: sql => pool.query(sql) };
  try {
    await pool.query(`CREATE SCHEMA ${schema}`);
    await pool.query(`
      CREATE TABLE organizations(id uuid PRIMARY KEY, user_id uuid, license_type_id uuid, business_plan_override boolean DEFAULT false);
      CREATE TABLE sys_license_types(id uuid, key text);
      CREATE TABLE licensing_plan_tiers(id uuid, tier_name text, display_name text, trial_enabled boolean, trial_duration_days int);
      CREATE TABLE licensing_coupon_codes(redeemed_by uuid, is_redeemed boolean, is_refunded boolean);
      CREATE TABLE licensing_pricing_plans(id uuid, name text, plan_key text);
      CREATE TABLE licensing_user_subscriptions(user_id uuid, active boolean, status text, plan_id uuid);
      CREATE TABLE licensing_plan_trials(id uuid DEFAULT gen_random_uuid(), user_id uuid, organization_id uuid, plan_tier_id uuid,
        trial_end_date timestamptz, is_active boolean DEFAULT true, UNIQUE(user_id, plan_tier_id));
      CREATE FUNCTION can_start_plan_trial(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$
        SELECT NOT EXISTS (SELECT FROM licensing_plan_trials WHERE user_id=$1 AND plan_tier_id=$2)
      $$;
    `);
    await migration.up(pgm);
    await migration.down(pgm);
    await migration.up(pgm);
    await pool.query("INSERT INTO organizations(id,user_id) VALUES ($2,$1)", params);
    await pool.query("INSERT INTO licensing_plan_tiers VALUES ($1,'BUSINESS_LARGE','Business',TRUE,7)", [tier]);
    const ordinary = await start();
    assert.equal(ordinary.rows[0].trial_days, 7);
    await pool.query("INSERT INTO licensing_coupon_codes VALUES ($1,TRUE,FALSE)", [owner]);
    assert.equal(await eligible(), false); // signup trial stays active
    await pool.query("UPDATE licensing_plan_trials SET trial_end_date=now()-interval '1 day'");
    assert.equal(await eligible(), true);
    await pool.query("UPDATE licensing_coupon_codes SET is_refunded=TRUE");
    assert.equal(await eligible(), false);
    await pool.query("UPDATE licensing_coupon_codes SET is_refunded=FALSE");
    await pool.query("INSERT INTO licensing_coupon_codes SELECT $1,TRUE,FALSE FROM generate_series(1,4)", [owner]);
    assert.equal(await eligible(), false);
    await pool.query("DELETE FROM licensing_coupon_codes WHERE ctid IN (SELECT ctid FROM licensing_coupon_codes LIMIT 4)");
    await pool.query("UPDATE organizations SET business_plan_override=TRUE");
    assert.equal(await eligible(), false);
    await pool.query("UPDATE organizations SET business_plan_override=FALSE");
    await pool.query("INSERT INTO licensing_pricing_plans VALUES ($1,'Expansion','business_appsumo_expansion')", [tier]);
    await pool.query("INSERT INTO licensing_user_subscriptions VALUES ($1,TRUE,'active',$2)", [owner,tier]);
    assert.equal(await eligible(), false);
    await pool.query("UPDATE licensing_user_subscriptions SET active=FALSE");
    const claims = (await Promise.all([start(), start()])).flatMap(r => r.rows);
    assert.equal(claims.length, 1);
    assert.equal(claims[0].trial_days, 14);
    assert.equal(claims[0].is_ltd_offer, true);
    await pool.query("UPDATE licensing_plan_trials SET is_active=FALSE");
    assert.equal(await eligible(), false);
    assert.equal((await start()).rowCount, 0);
    assert.equal((await pool.query("SELECT * FROM licensing_plan_trials")).rowCount, 2);
  } finally {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  }
});
