#!/usr/bin/env node
/**
 * GOAL-066 / AC-531 的 scores 产物归属与身份校验（唯一真源）。
 *
 * 历史问题：AC-531 与 AC-541（Voxt 验证）都曾把各自的 scores 写到同一个
 * `<DATA_ROOT>/out` 根下的 `scores.json`。sibling 每跑一轮打分就覆盖 AC-531 的底物，判据于是自己变红。
 * 自本文件起：
 *   - AC-531 独占 `<DATA_ROOT>/out/goal-066/scores.json`（out/goal-066/scores.json）；
 *   - AC-541 继续拥有 `<DATA_ROOT>/out` 根下的 `scores.json`，本目录不读它、不写它；
 *   - 所有读取 AC-531 产物的入口先走 `assertAc531Scores`，外来产物 fail-closed 并给出具名原因，
 *     不再冒名成“臂数不对”。
 *
 * 只做身份/形状断言，不重算分数。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 外部 data root；测试/复算可用 env 覆盖。 */
export const DATA_ROOT = process.env.VOICE_VALIDATION_DATA_ROOT ?? '/data/home/yale/voice-validation-data';

/** AC-531 独占相对路径（保留字面量，供 grep 与复跑命令引用）。 */
export const SCORES_ARTIFACT_REL = 'out/goal-066/scores.json';

/** AC-531 专属 scores 产物绝对路径。 */
export const SCORES_ARTIFACT = join(DATA_ROOT, SCORES_ARTIFACT_REL);

/** PREREG §4 冻结语料 id。 */
export const AC531_CORPUS_ID = 'voice-corpus-0c2e455b90e9b149';

/** PREREG §4 冻结阈值（与 score.mjs#THRESHOLDS 同值；逐键相等才算同一形状）。 */
export const AC531_THRESHOLDS = Object.freeze({
  cerWerAbsolute: 0.02,
  identifierAbsolute: -0.05,
  echoRateMax: 0.02,
  semanticAbsolute: -0.05,
  expectedSamples: 48,
});

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const describe = (value) => (value === undefined ? 'undefined' : JSON.stringify(value));

/** 解析任意 data root 下的 AC-531 专属产物路径（默认 DATA_ROOT）。 */
export function scoresArtifactPath(dataRoot = DATA_ROOT) {
  return join(dataRoot, SCORES_ARTIFACT_REL);
}

/**
 * AC-531 scores 的身份/形状闸。外来产物（例如 AC-541 的 36 臂文件）在这里以具名原因失败：
 * 消息里带实际 corpus 与实际的 threshold 键，便于分辨“读错文件”而不是“分数变差”。
 */
export function assertAc531Scores(scores) {
  const problems = [];

  if (scores?.schemaVersion !== 1) {
    problems.push(`schemaVersion=${describe(scores?.schemaVersion)} (AC-531 scores use schemaVersion 1)`);
  }

  let actualCorpus = null;
  if (isPlainObject(scores) && typeof scores.corpusId === 'string') actualCorpus = scores.corpusId;
  else if (isPlainObject(scores?.corpus) && typeof scores.corpus.id === 'string') actualCorpus = scores.corpus.id;
  if (actualCorpus !== AC531_CORPUS_ID) {
    problems.push(`corpus=${describe(actualCorpus)} (AC-531 corpusId is ${AC531_CORPUS_ID})`);
  }

  const thresholds = isPlainObject(scores?.thresholds) ? scores.thresholds : null;
  const actualKeys = thresholds ? Object.keys(thresholds).sort() : [];
  const expectedKeys = Object.keys(AC531_THRESHOLDS).sort();
  const missing = expectedKeys.filter((key) => !actualKeys.includes(key));
  const extra = actualKeys.filter((key) => !expectedKeys.includes(key));
  const moved = expectedKeys.filter((key) => actualKeys.includes(key) && thresholds[key] !== AC531_THRESHOLDS[key]);
  if (!thresholds || missing.length > 0 || extra.length > 0 || moved.length > 0) {
    const detail = thresholds
      ? `actual keys=[${actualKeys.join(', ')}]${extra.length ? ` extra=[${extra.join(', ')}]` : ''}` +
        `${missing.length ? ` missing=[${missing.join(', ')}]` : ''}${moved.length ? ` moved=[${moved.join(', ')}]` : ''}`
      : `thresholds=${describe(scores?.thresholds)}`;
    problems.push(`thresholds ${detail} (AC-531 thresholds are ${expectedKeys.join(', ')})`);
  }

  if (!isPlainObject(scores?.arms)) {
    problems.push(`arms=${describe(typeof scores?.arms)} (AC-531 scores carry an arms object)`);
  }

  if (problems.length > 0) {
    // Always name what was actually read: the corpus and the threshold keys, even when the
    // corpus happens to match (AC-541 nests it under corpus.id and shares the same corpus).
    throw new Error(
      `not AC-531 scores artifact: corpus=${describe(actualCorpus)}; threshold keys=[${actualKeys.join(', ')}]; ` +
        `${problems.join('; ')}`,
    );
  }
  return scores;
}

/** 读取并验证 AC-531 专属产物；读取/解析/身份任何一步失败都抛具名错误。 */
export function readAc531Scores(path = SCORES_ARTIFACT) {
  let scores;
  try {
    scores = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`not AC-531 scores artifact: ${path} is not readable JSON: ${error.message}`);
  }
  return assertAc531Scores(scores);
}
