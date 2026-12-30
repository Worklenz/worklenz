import fs from "fs";
import path from "path";

/**
 * 1792195200000_client-lifecycle-soft-delete patches the live create_project / update_project so that a project
 * is never attached to a deleted client. A migration written after it that redefines either function from an older
 * copy would silently undo that, so this fails when one does not keep the `deleted_at IS NULL` filter, unless
 * 1796980000000_reset_portal_sharing_on_client_change patches the lookup again after it.
 */

const MIGRATIONS_DIR = path.resolve(__dirname, "../../database/pg-migrations");
const PATCH_MIGRATION = "1792195200000_client-lifecycle-soft-delete.js";
const REPAIR_MIGRATION = "1796980000000_reset_portal_sharing_on_client_change.js";
const timestampOf = (file: string) => Number(file.split("_")[0]);

const CLIENT_LOOKUP = /SELECT\s+id\s+FROM\s+clients\s+WHERE\s+LOWER\(name\)\s*=\s*LOWER\(_client_name\)[^;]*;/gi;
const DEFINES_PROJECT_FUNCTION = /CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+(create|update)_project\s*\(\s*_body\s+json\s*\)/i;

const migrationFiles = fs
  .readdirSync(MIGRATIONS_DIR)
  .filter(file => file.endsWith(".js"))
  .sort();

describe("client lookups in create_project / update_project", () => {
  it("the patch migration rewrites the lookup to skip deleted clients", () => {
    const source = fs.readFileSync(path.join(MIGRATIONS_DIR, PATCH_MIGRATION), "utf8");
    expect(source).toContain("AND team_id = _team_id AND deleted_at IS NULL INTO _client_id;");
  });

  it("the repair migration patches both functions back to a lookup that skips deleted clients", () => {
    const up = fs.readFileSync(path.join(MIGRATIONS_DIR, REPAIR_MIGRATION), "utf8").split("exports.down")[0];
    expect(up).toContain("pgm.sql(patchFunction('create_project', [OLD_LOOKUP], LIVE_LOOKUP));");
    expect(up).toContain("pgm.sql(patchFunction('update_project', [OLD_LOOKUP, LIVE_LOOKUP], UPDATE_LOOKUP));");
    expect(up).toMatch(/const LIVE_LOOKUP =\s*'[^']*deleted_at IS NULL INTO _client_id;'/);
  });

  it("no migration after the repair redefines them without the deleted-client filter", () => {
    const offenders: string[] = [];
    for (const file of migrationFiles) {
      if (timestampOf(file) <= timestampOf(REPAIR_MIGRATION)) continue;
      const source = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
      if (!DEFINES_PROJECT_FUNCTION.test(source)) continue;
      const lookups = source.match(CLIENT_LOOKUP) ?? [];
      if (lookups.length === 0 || lookups.some(lookup => !/deleted_at\s+IS\s+NULL/i.test(lookup))) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});
