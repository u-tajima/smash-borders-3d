import { AchievementDef, MatchStats, SaveData } from './types';

const STORAGE_KEY = 'smash_borders_3d_achievements_v1';

export const ACHIEVEMENTS: AchievementDef[] = [
  {
    id: 'first_match_win',
    title: '初陣突破',
    conditionText: '対戦で初めて勝利を収める',
    unlockHint: '解放枠: 試作施設バリエーション',
  },
  {
    id: 'combo_5',
    title: 'スマッシュチェイン',
    conditionText: '1ターンに5コンボ以上を達成',
    unlockHint: '解放枠: アタッカー拡張スロット',
  },
  {
    id: 'combo_10',
    title: 'ボーダーズ・マスター',
    conditionText: '1ターンに10コンボ以上を達成',
    unlockHint: '解放枠: 上位トリガー解放権',
  },
  {
    id: 'aerial_ko',
    title: 'エアリアル・フィニッシュ',
    conditionText: '空中の敵または対空追撃で撃破する',
    unlockHint: '解放枠: 立体機動ユニット枠',
  },
  {
    id: 'double_followup',
    title: 'クロスファイア',
    conditionText: '1ターン中に味方2体の追撃を発動',
    unlockHint: '解放枠: 連携戦術モジュール',
  },
  {
    id: 'spike_ko',
    title: 'トラップ・デモリッション',
    conditionText: 'トゲブロックのダメージまたは爆発で撃破',
    unlockHint: '解放枠: 重火器トラップ施設',
  },
  {
    id: 'core_crash',
    title: 'レッキング・コア',
    conditionText: '敵キャラを吹き飛ばして敵の本丸に激突させる',
    unlockHint: '解放枠: 攻城戦術モジュール',
  },
  {
    id: 'flawless_win',
    title: 'パーフェクト・スクワッド',
    conditionText: '味方3体が全員生存した状態で勝利',
    unlockHint: '解放枠: エリート部隊エンブレム',
  },
];

export function loadSaveData(): SaveData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        unlockedAchievements: [],
        bestComboEver: 0,
        totalMatches: 0,
        totalAerialKos: 0,
        clearedStages: [],
        trophies: 100,
      };
    }
    const parsed = JSON.parse(raw) as Partial<SaveData>;
    return {
      unlockedAchievements: Array.isArray(parsed.unlockedAchievements)
        ? parsed.unlockedAchievements
        : [],
      bestComboEver:
        typeof parsed.bestComboEver === 'number' ? parsed.bestComboEver : 0,
      totalMatches:
        typeof parsed.totalMatches === 'number' ? parsed.totalMatches : 0,
      totalAerialKos:
        typeof parsed.totalAerialKos === 'number' ? parsed.totalAerialKos : 0,
      clearedStages: Array.isArray(parsed.clearedStages)
        ? parsed.clearedStages
        : [],
      trophies: typeof parsed.trophies === 'number' ? parsed.trophies : 100,
    };
  } catch {
    return {
      unlockedAchievements: [],
      bestComboEver: 0,
      totalMatches: 0,
      totalAerialKos: 0,
      clearedStages: [],
      trophies: 100,
    };
  }
}

export function saveSaveData(data: SaveData): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors in restricted environments
  }
}

export function recordStageClear(stageId: string): void {
  const save = loadSaveData();
  if (!save.clearedStages.includes(stageId)) {
    save.clearedStages.push(stageId);
    saveSaveData(save);
  }
}

export function updateTrophies(delta: number): { before: number; after: number } {
  const save = loadSaveData();
  const before = save.trophies;
  const after = Math.max(0, before + delta);
  save.trophies = after;
  saveSaveData(save);
  return { before, after };
}

export function evaluateAchievements(
  stats: MatchStats,
  opts: { matchFinished?: boolean; playerWon?: boolean; flawlessWinner?: boolean } = {}
): AchievementDef[] {
  const save = loadSaveData();
  const newlyUnlocked: AchievementDef[] = [];

  const tryUnlock = (id: string) => {
    if (!save.unlockedAchievements.includes(id)) {
      save.unlockedAchievements.push(id);
      const def = ACHIEVEMENTS.find((a) => a.id === id);
      if (def) newlyUnlocked.push(def);
    }
  };

  if (stats.maxCombo > save.bestComboEver) {
    save.bestComboEver = stats.maxCombo;
  }

  if (stats.maxCombo >= 5) tryUnlock('combo_5');
  if (stats.maxCombo >= 10) tryUnlock('combo_10');
  if (stats.aerialKos >= 1) tryUnlock('aerial_ko');
  if (stats.totalFollowUpsInBestTurn >= 2 || stats.currentTurnFollowUps >= 2) {
    tryUnlock('double_followup');
  }
  if (stats.spikeKos >= 1) tryUnlock('spike_ko');
  if (stats.hqCrashHits >= 1) tryUnlock('core_crash');

  if (opts.matchFinished) {
    save.totalMatches += 1;
    save.totalAerialKos += stats.aerialKos;
    if (opts.playerWon !== false) {
      tryUnlock('first_match_win');
      if (opts.flawlessWinner) {
        tryUnlock('flawless_win');
      }
    }
  }

  saveSaveData(save);
  return newlyUnlocked;
}
