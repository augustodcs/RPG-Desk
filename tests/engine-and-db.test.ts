import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveHybridRoll } from '../src/shared/engine/dice.ts';
import { evaluateFormula, extractDependencies, parseFormula } from '../src/shared/engine/formula.ts';
import { createHotBackupZip } from '../src/server/backup.ts';
import { initDatabase } from '../src/server/db.ts';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('AST Formula Engine (No eval)', () => {
  it('computes Old Dragon attribute modifiers and Armor Class accurately', () => {
    expect(evaluateFormula('mod(10)', {})).toBe(0);
    expect(evaluateFormula('mod(16)', {})).toBe(3);
    expect(evaluateFormula('mod(9)', {})).toBe(-1);

    const ca = evaluateFormula('10 + mod(des) + armadura_bonus', {
      des: 16,
      armadura_bonus: 3,
    });
    expect(ca).toBe(16);
  });

  it('extracts variable dependencies including @field syntax', () => {
    const ast = parseFormula('10 + mod(@des) + @escudo - penalidade_clima');
    const deps = extractDependencies(ast);
    expect(deps).toEqual(['des', 'escudo', 'penalidade_clima']);
  });
});

describe('Hybrid Dice Roller (Physical & Digital)', () => {
  it('validates physical dice bounds and sums category modifiers', () => {
    const roll = resolveHybridRoll({
      actorName: 'Elrond',
      actionTitle: 'Investigar Porta',
      actionCategory: 'investigation',
      die: 'd20',
      rollSource: 'physical',
      physicalValue: 17,
      modifiers: [
        { label: 'INT', value: 2, source: 'attribute' },
        { label: 'Frio Intenso', value: -2, source: 'environment' },
      ],
    });
    expect(roll.rawDieValue).toBe(17);
    expect(roll.totalModifier).toBe(0);
    expect(roll.finalTotal).toBe(17);

    expect(() =>
      resolveHybridRoll({
        actorName: 'Elrond',
        actionTitle: 'Erro',
        actionCategory: 'general',
        die: 'd6',
        rollSource: 'physical',
        physicalValue: 8,
      })
    ).toThrow();
  });

  it('produces valid cryptographic digital rolls within die range', () => {
    for (let i = 0; i < 40; i++) {
      const r = resolveHybridRoll({
        actorName: 'Lira',
        actionTitle: 'Ataque',
        actionCategory: 'combat',
        die: 'd12',
        rollSource: 'digital',
      });
      expect(r.rawDieValue).toBeGreaterThanOrEqual(1);
      expect(r.rawDieValue).toBeLessThanOrEqual(12);
    }
  });
});

describe('SQLite WAL Database & Hot Backup', () => {
  it('initializes in WAL mode, enforces rollback on error, and creates a valid .zip backup', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rpgdesk-test-'));
    tempDirs.push(tmp);

    const db = initDatabase(tmp);
    const telemetry = db.getTelemetry();

    expect(telemetry.journalMode).toBe('WAL');
    expect(telemetry.tablesCount).toBeGreaterThanOrEqual(4);
    expect(telemetry.bootstrappedSuperAdmin).toBe(false);

    // Verify rollback on failed transaction
    expect(() =>
      db.runTransaction(() => {
        db.sqlite
          .prepare(
            "INSERT INTO app_settings (key, value_json) VALUES ('test_key', '{\"ok\":true}')"
          )
          .run();
        throw new Error('Simulated failure');
      })
    ).toThrow('Simulated failure');

    const rowAfterRollback = db.sqlite
      .prepare("SELECT value_json FROM app_settings WHERE key = 'test_key'")
      .get();
    expect(rowAfterRollback).toBeUndefined();

    // Commit valid record and generate hot backup zip
    db.runTransaction(() => {
      db.sqlite
        .prepare("INSERT INTO app_settings (key, value_json) VALUES ('campaign_mode', '\"lan\"')")
        .run();
    });

    const backupInfo = await createHotBackupZip(db);
    expect(fs.existsSync(backupInfo.filePath)).toBe(true);
    expect(backupInfo.sizeBytes).toBeGreaterThan(100);

    db.close();
  });
});
